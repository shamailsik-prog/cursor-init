/**
 * P4 Notification Centre (in-app only). Spec section P4.
 *
 * Notices are derived on read from existing draft events, court appearances,
 * court check-out events and deadline follow-ups. Producer modules are not hooked.
 * WhatsApp, SMS and email stay disabled.
 */
import { FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { COURT_APPEARANCES_COLLECTION, COURT_PRESENCE_EVENTS_COLLECTION } from "@/lib/court-presence/collections"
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
import {
  deriveNotices,
  maxClass,
  membershipActive,
  visibleCheckout,
  visibleMatter,
  type DerivedNotice,
  type NotifyKind,
  type NotifyPriority,
} from "./derive"
import { inQuietHours, NOTIFY_TIMEZONE, parseHhMm, type QuietHours } from "./quietHours"

const badQuery = () => new HttpError(400, "invalid_query")
const badBody = () => new HttpError(400, "invalid_body")
const notFound = () => new HttpError(404, "not_found")

const PRIORITIES = new Set(["high", "normal", "low"])
const DRAFT_EVENTS = new Set(["draft.autosaved", "draft.gated", "draft.approved"])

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

function matterIdsOf(row: DocumentData): string[] {
  if (Array.isArray(row.matterIds)) {
    return row.matterIds.filter((id: unknown): id is string => typeof id === "string" && id !== "")
  }
  return typeof row.matterId === "string" && row.matterId !== "" ? [row.matterId] : []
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
  if (isTombstoneFor(tombSnap.data(), caller.firmId, matterId) || tombSnap.exists) return false
  const matter = matterSnap.data()
  if (!matter || matter.firmId !== caller.firmId) return false
  if (!isKnownClassification(matter.classification)) return false
  if (rankOf(matter.classification) > rankOf(caller.clearanceLevel)) return false
  if (!memberSnap.exists || !membershipActive(memberSnap.data())) return false
  return true
}

async function noticeStillVisible(caller: Caller, row: DocumentData): Promise<boolean> {
  const ids = matterIdsOf(row)
  if (ids.length === 0) return matterStillVisible(caller, null, row.classification)
  for (const matterId of ids) {
    if (!(await matterStillVisible(caller, matterId, row.classification))) return false
  }
  return true
}

async function derivedStillAuthorised(caller: Caller, notice: DerivedNotice): Promise<boolean> {
  if (!isKnownClassification(notice.classification)) return false
  if (rankOf(notice.classification) > rankOf(caller.clearanceLevel)) return false
  if (notice.kind === "court_checkout") {
    return (await visibleCheckout(caller, notice.matterIds, notice.classification)) !== null
  }
  if (notice.matterId === null) return true
  return (await visibleMatter(caller, notice.matterId, notice.classification)) !== null
}

async function persistDerived(caller: Caller, derived: DerivedNotice[]): Promise<void> {
  const col = adminDb().collection(P4_NOTIFICATIONS_COLLECTION)
  for (const notice of derived) {
    if (!(await derivedStillAuthorised(caller, notice))) continue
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
          matterIds: notice.matterIds,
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
        matterIds: notice.matterIds,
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
  const snap = await adminDb()
    .collection(P4_NOTIFICATIONS_COLLECTION)
    .where("userId", "==", caller.uid)
    .orderBy("occurredAt", "desc")
    .limit(400)
    .get()
  const out: Array<{ id: string; row: DocumentData }> = []
  for (const doc of snap.docs) {
    if (!derivedIds.has(doc.id)) continue
    const row = doc.data()
    if (row.firmId !== caller.firmId) continue
    if (!(await noticeStillVisible(caller, row))) continue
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
  if (!(await noticeStillVisible(caller, row))) throw notFound()
  return { id: snap.id, row }
}

type LiveSource = {
  classification: Classification
  matterIds: string[]
  title: string
}

async function readLiveSource(tx: Transaction, caller: Caller, row: DocumentData): Promise<LiveSource | null> {
  const kind = row.kind as NotifyKind
  const sourceId = typeof row.sourceId === "string" ? row.sourceId : ""
  if (!sourceId) return null
  const db = adminDb()
  if (kind === "hearing") {
    const src = (await tx.get(db.collection(COURT_APPEARANCES_COLLECTION).doc(sourceId))).data()
    if (!src || src.firmId !== caller.firmId || src.briefHolderId !== caller.uid) return null
    const matterId = typeof src.matterId === "string" ? src.matterId : ""
    if (!matterId || !isKnownClassification(src.classification)) return null
    return { classification: src.classification, matterIds: [matterId], title: "Hearing scheduled" }
  }
  if (kind === "court_checkout") {
    const src = (await tx.get(db.collection(COURT_PRESENCE_EVENTS_COLLECTION).doc(sourceId))).data()
    if (!src || src.firmId !== caller.firmId || src.type !== "court.checkout" || src.advocateId !== caller.uid) return null
    if (!isKnownClassification(src.classification)) return null
    const matterIds = Array.isArray(src.casesAttended)
      ? src.casesAttended.filter((id: unknown): id is string => typeof id === "string" && id !== "")
      : []
    return { classification: src.classification, matterIds, title: "Court check-out recorded" }
  }
  if (kind === "draft") {
    const src = (await tx.get(db.collection("events").doc(sourceId))).data()
    if (!src || src.firmId !== caller.firmId || typeof src.name !== "string" || !DRAFT_EVENTS.has(src.name)) return null
    const payload = src.payload
    if (payload === null || typeof payload !== "object") return null
    const matterId = (payload as { matterId?: unknown }).matterId
    if (typeof matterId !== "string" || matterId === "" || !isKnownClassification(src.classification)) return null
    const title = src.name === "draft.approved" ? "Draft approved" : src.name === "draft.gated" ? "Draft gated" : "Draft updated"
    return { classification: src.classification, matterIds: [matterId], title }
  }
  if (kind === "deadline") {
    const src = (await tx.get(db.collection("follow_ups").doc(sourceId))).data()
    if (!src || src.firmId !== caller.firmId) return null
    const matterId = typeof src.matterId === "string" ? src.matterId : ""
    if (!matterId || !isKnownClassification(src.classification)) return null
    return { classification: src.classification, matterIds: [matterId], title: "Deadline approaching" }
  }
  return null
}

async function liveClearance(
  tx: Transaction,
  caller: Caller,
  live: LiveSource
): Promise<{ classification: Classification; visible: boolean }> {
  let classification = live.classification
  if (live.matterIds.length === 0) {
    const visible = rankOf(classification) <= rankOf(caller.clearanceLevel)
    return { classification, visible }
  }
  for (const matterId of live.matterIds) {
    const db = adminDb()
    const [matterSnap, tombSnap, memberSnap] = await Promise.all([
      tx.get(db.collection("matters").doc(matterId)),
      tx.get(db.collection(MATTER_TOMBSTONES).doc(matterId)),
      tx.get(db.collection("matter_members").doc(`${matterId}_${caller.uid}`)),
    ])
    if (isTombstoneFor(tombSnap.data(), caller.firmId, matterId) || tombSnap.exists) {
      return { classification, visible: false }
    }
    const matter = matterSnap.data()
    if (!matter || matter.firmId !== caller.firmId || !isKnownClassification(matter.classification)) {
      return { classification, visible: false }
    }
    if (!memberSnap.exists || !membershipActive(memberSnap.data())) {
      return { classification, visible: false }
    }
    classification = maxClass(classification, matter.classification)
    classification = maxClass(classification, live.classification)
  }
  return { classification, visible: rankOf(classification) <= rankOf(caller.clearanceLevel) }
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
    let denied = false
    await adminDb().runTransaction(async (tx) => {
      denied = false
      const fresh = (await tx.get(ref)).data()
      if (!fresh || fresh.firmId !== caller.firmId || fresh.userId !== caller.uid) throw notFound()
      const live = await readLiveSource(tx, caller, fresh)
      if (!live) throw notFound()
      const checked = await liveClearance(tx, caller, live)
      const stored = isKnownClassification(fresh.classification) ? fresh.classification : "privileged-restricted"
      const nextClass = rankOf(stored) >= rankOf(checked.classification) ? stored : checked.classification
      if (nextClass !== stored) tx.update(ref, { classification: nextClass })
      if (!checked.visible || rankOf(nextClass) > rankOf(caller.clearanceLevel)) {
        denied = true
        await audit.stage(tx, "deny", "not_found")
        return
      }
      await audit.stage(tx, "allow", "ok")
      tx.update(ref, { read: true, readAt: FieldValue.serverTimestamp(), classification: nextClass })
    })
    if (denied) throw notFound()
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
