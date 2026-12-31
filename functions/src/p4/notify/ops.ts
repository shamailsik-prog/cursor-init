/**
 * P4 Notification Centre (in-app only). Spec section P4.
 *
 * Notices are derived on read from existing draft events, court appearances,
 * court check-out events and deadline follow-ups. Producer modules are not hooked.
 * WhatsApp, SMS and email stay disabled.
 */
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import type { CallAudit, Data, FirmOperation, Session } from "../../p5/common"
import { isSafeDocId } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { requireInAppOnly } from "./channels"
import { P4_CHANNEL_PREFS_COLLECTION, P4_NOTIFICATIONS_COLLECTION } from "./collections"
import { deriveNotices, type DerivedNotice, type NotifyPriority } from "./derive"
import { inQuietHours, NOTIFY_TIMEZONE, parseHhMm, type QuietHours } from "./quietHours"

const badQuery = () => new HttpError(400, "invalid_query")
const badBody = () => new HttpError(400, "invalid_body")
const notFound = () => new HttpError(404, "not_found")

const PRIORITIES = new Set(["high", "normal", "low"])

export type NoticeView = {
  notificationId: string
  kind: string
  priority: string
  title: string
  matterId: string | null
  sourceId: string
  classification: string
  read: boolean
  readAt: string | null
  occurredAt: string | null
  quietSuppressed: boolean
}

export type PrefsView = {
  channels: { in_app: true }
  quietHours: QuietHours | null
  timezone: typeof NOTIFY_TIMEZONE
}

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

function prefsId(firmId: string, uid: string): string {
  return `${firmId}_${uid}`
}

function parsePriority(value: unknown): NotifyPriority | undefined {
  if (value === undefined || value === "") return undefined
  if (typeof value !== "string" || !PRIORITIES.has(value)) throw badQuery()
  return value as NotifyPriority
}

function parseQuietHours(value: unknown): QuietHours | null {
  if (value === undefined || value === null) return null
  if (typeof value !== "object" || Array.isArray(value)) throw badBody()
  const rec = value as Record<string, unknown>
  const start = parseHhMm(rec.start)
  const end = parseHhMm(rec.end)
  if (!start || !end) throw badBody()
  if (rec.timezone !== undefined && rec.timezone !== NOTIFY_TIMEZONE) throw badBody()
  return { start, end }
}

async function loadPrefs(firmId: string, uid: string): Promise<PrefsView> {
  const snap = await adminDb().collection(P4_CHANNEL_PREFS_COLLECTION).doc(prefsId(firmId, uid)).get()
  const row = snap.data()
  const quiet =
    row && row.quietHours && typeof row.quietHours === "object"
      ? parseQuietStored(row.quietHours)
      : null
  return { channels: { in_app: true }, quietHours: quiet, timezone: NOTIFY_TIMEZONE }
}

function parseQuietStored(raw: unknown): QuietHours | null {
  if (raw === null || typeof raw !== "object") return null
  const rec = raw as Record<string, unknown>
  const start = parseHhMm(rec.start)
  const end = parseHhMm(rec.end)
  if (!start || !end) return null
  return { start, end }
}

async function matterStillVisible(caller: Caller, matterId: string | null, classification: unknown): Promise<boolean> {
  if (!isKnownClassification(classification)) return false
  if (rankOf(classification) > rankOf(caller.clearanceLevel)) return false
  if (matterId === null) return true
  const [matterSnap, tombSnap, memberSnap] = await Promise.all([
    adminDb().collection("matters").doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
    adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get(),
  ])
  if (isTombstoneFor(tombSnap.data(), caller.firmId, matterId)) return false
  const matter = matterSnap.data()
  if (!matter || matter.firmId !== caller.firmId) return false
  if (!isKnownClassification(matter.classification)) return false
  if (rankOf(matter.classification) > rankOf(caller.clearanceLevel)) return false
  if (!memberSnap.exists) return false
  return true
}

async function persistDerived(caller: Caller, derived: DerivedNotice[]): Promise<void> {
  const col = adminDb().collection(P4_NOTIFICATIONS_COLLECTION)
  for (const notice of derived) {
    const ref = col.doc(notice.notificationId)
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      const live = snap.data()
      if (!live) {
        tx.create(ref, {
          firmId: caller.firmId,
          userId: caller.uid,
          kind: notice.kind,
          priority: notice.priority,
          title: notice.title,
          matterId: notice.matterId,
          sourceId: notice.sourceId,
          classification: notice.classification,
          read: false,
          readAt: null,
          occurredAt: Timestamp.fromMillis(notice.occurredAtMs),
          createdAt: FieldValue.serverTimestamp(),
        })
        return
      }
      if (live.firmId !== caller.firmId || live.userId !== caller.uid) return
      const stored = isKnownClassification(live.classification) ? live.classification : "privileged-restricted"
      const nextClass: Classification =
        rankOf(stored) >= rankOf(notice.classification) ? stored : notice.classification
      tx.update(ref, {
        priority: notice.priority,
        title: notice.title,
        classification: nextClass,
        occurredAt: Timestamp.fromMillis(notice.occurredAtMs),
      })
    })
  }
}

function viewOf(id: string, row: DocumentData, quiet: boolean): NoticeView {
  const priority = typeof row.priority === "string" ? row.priority : "normal"
  return {
    notificationId: id,
    kind: String(row.kind ?? ""),
    priority,
    title: String(row.title ?? ""),
    matterId: typeof row.matterId === "string" ? row.matterId : null,
    sourceId: String(row.sourceId ?? ""),
    classification: String(row.classification ?? ""),
    read: row.read === true,
    readAt: iso(row.readAt),
    occurredAt: iso(row.occurredAt),
    quietSuppressed: quiet && priority !== "high",
  }
}

async function visibleStored(caller: Caller, derivedIds: Set<string>): Promise<Array<{ id: string; row: DocumentData }>> {
  const snap = await adminDb().collection(P4_NOTIFICATIONS_COLLECTION).where("userId", "==", caller.uid).limit(400).get()
  const out: Array<{ id: string; row: DocumentData }> = []
  for (const doc of snap.docs) {
    if (!derivedIds.has(doc.id)) continue
    const row = doc.data()
    if (row.firmId !== caller.firmId) continue
    const matterId = typeof row.matterId === "string" ? row.matterId : null
    if (!(await matterStillVisible(caller, matterId, row.classification))) continue
    out.push({ id: doc.id, row })
  }
  return out
}

export const getNotificationsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: P4_NOTIFICATIONS_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    await requirePermission(caller, "notify.read")
    const priority = parsePriority(data.priority)
    const unreadOnly = data.unreadOnly === "true" || data.unreadOnly === true
    const nowMs = session.now ?? Date.now()
    const derived = await deriveNotices(caller, nowMs)
    await persistDerived(caller, derived)
    const prefs = await loadPrefs(caller.firmId, caller.uid)
    const quiet = inQuietHours(nowMs, prefs.quietHours)
    const stored = await visibleStored(caller, new Set(derived.map((d) => d.notificationId)))
    let notifications = stored.map(({ id, row }) => viewOf(id, row, quiet))
    if (priority) notifications = notifications.filter((n) => n.priority === priority)
    if (unreadOnly) notifications = notifications.filter((n) => !n.read)
    notifications.sort((a, b) => (b.occurredAt ?? "").localeCompare(a.occurredAt ?? "") || a.notificationId.localeCompare(b.notificationId))
    const unreadCount = stored.filter(({ row }) => {
      if (row.read === true) return false
      if (quiet && row.priority !== "high") return false
      return true
    }).length
    await audit.allow()
    return {
      notifications,
      unreadCount,
      quietHoursActive: quiet,
      timezone: NOTIFY_TIMEZONE,
      prefs,
    }
  },
}

async function loadOwnNotice(caller: Caller, notificationId: string): Promise<{ id: string; row: DocumentData }> {
  if (!isSafeDocId(notificationId)) throw notFound()
  const snap = await adminDb().collection(P4_NOTIFICATIONS_COLLECTION).doc(notificationId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.userId !== caller.uid) throw notFound()
  const matterId = typeof row.matterId === "string" ? row.matterId : null
  if (!(await matterStillVisible(caller, matterId, row.classification))) throw notFound()
  return { id: snap.id, row }
}

export const markReadOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.mark_read",
  target: P4_NOTIFICATIONS_COLLECTION,
  run: async (session: Session, data: Data, audit: CallAudit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    await requirePermission(caller, "notify.mark_read")
    const notificationId = data.notificationId
    if (typeof notificationId !== "string" || notificationId === "") throw badBody()
    const current = await loadOwnNotice(caller, notificationId)
    if (typeof current.row.matterId === "string") recordOperationMatter(current.row.matterId)
    audit.target = `${P4_NOTIFICATIONS_COLLECTION}/${current.id}`
    const ref = adminDb().collection(P4_NOTIFICATIONS_COLLECTION).doc(current.id)
    await adminDb().runTransaction(async (tx) => {
      const fresh = (await tx.get(ref)).data()
      if (!fresh || fresh.firmId !== caller.firmId || fresh.userId !== caller.uid) throw notFound()
      const matterId = typeof fresh.matterId === "string" ? fresh.matterId : null
      if (matterId) {
        const member = await tx.get(adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`))
        if (!member.exists) throw notFound()
        const matter = (await tx.get(adminDb().collection("matters").doc(matterId))).data()
        if (!matter || matter.firmId !== caller.firmId) throw notFound()
        if (!isKnownClassification(matter.classification) || rankOf(matter.classification) > rankOf(caller.clearanceLevel)) {
          throw notFound()
        }
      }
      if (!isKnownClassification(fresh.classification) || rankOf(fresh.classification) > rankOf(caller.clearanceLevel)) {
        throw notFound()
      }
      await audit.stage(tx, "allow", "ok")
      tx.update(ref, { read: true, readAt: FieldValue.serverTimestamp() })
    })
    audit.committed()
    const after = (await ref.get()).data() ?? current.row
    const notification = viewOf(current.id, { ...after, read: true }, false)
    return {
      matterId: notification.matterId,
      classification: notification.classification,
      notification,
    }
  },
}

export const setChannelPrefsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.prefs",
  target: P4_CHANNEL_PREFS_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    await requirePermission(caller, "notify.prefs")
    requireInAppOnly(data)
    const quietHours = parseQuietHours(data.quietHours)
    const ref = adminDb().collection(P4_CHANNEL_PREFS_COLLECTION).doc(prefsId(caller.firmId, caller.uid))
    audit.target = `${P4_CHANNEL_PREFS_COLLECTION}/${ref.id}`
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, {
        firmId: caller.firmId,
        userId: caller.uid,
        channels: { in_app: true },
        quietHours,
        timezone: NOTIFY_TIMEZONE,
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    audit.committed()
    return { prefs: { channels: { in_app: true }, quietHours, timezone: NOTIFY_TIMEZONE } }
  },
}
