import { createHash } from "node:crypto"
import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { COURT_APPEARANCES_COLLECTION, COURT_PRESENCE_EVENTS_COLLECTION } from "@/lib/court-presence/collections"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { adminDb } from "../../admin"
import { isKnownClassification, rankOf } from "../../p5/classification"
import type { Caller } from "../../p5/auth"

export type NotifyKind = "hearing" | "deadline" | "court_checkout" | "draft"
export type NotifyPriority = "high" | "normal" | "low"

export type DerivedNotice = {
  notificationId: string
  kind: NotifyKind
  priority: NotifyPriority
  title: string
  matterId: string | null
  matterIds: string[]
  sourceId: string
  classification: Classification
  occurredAtMs: number
}

const DRAFT_EVENTS = new Set(["draft.autosaved", "draft.gated", "draft.approved"])
const SCAN_CAP = 400

export function notificationDocId(firmId: string, uid: string, kind: string, sourceId: string): string {
  return createHash("sha256").update(`${firmId}\0${uid}\0${kind}\0${sourceId}`, "utf8").digest("hex")
}

export function msOf(value: unknown): number | null {
  if (value instanceof Timestamp) return value.toMillis()
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function maxClass(a: Classification, b: Classification): Classification {
  return rankOf(a) >= rankOf(b) ? a : b
}

export function membershipActive(data: DocumentData | undefined): boolean {
  return data !== undefined && data.active !== false
}

async function loadMatter(
  firmId: string,
  matterId: string
): Promise<{ classification: Classification } | null> {
  const [matterSnap, tombSnap] = await Promise.all([
    adminDb().collection("matters").doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
  ])
  const matter = matterSnap.data()
  if (!matter || matter.firmId !== firmId) return null
  if (isTombstoneFor(tombSnap.data(), firmId, matterId) || tombSnap.exists) return null
  if (!isKnownClassification(matter.classification)) return null
  return { classification: matter.classification }
}

async function isMember(matterId: string, uid: string): Promise<boolean> {
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).get()
  return snap.exists && membershipActive(snap.data())
}

function within(label: Classification, clearance: Classification): boolean {
  return rankOf(label) <= rankOf(clearance)
}

export async function visibleMatter(
  caller: Caller,
  matterId: string,
  rowClass: unknown
): Promise<Classification | null> {
  if (!isKnownClassification(rowClass)) return null
  const matter = await loadMatter(caller.firmId, matterId)
  if (!matter) return null
  if (!(await isMember(matterId, caller.uid))) return null
  const classification = maxClass(rowClass, matter.classification)
  if (!within(classification, caller.clearanceLevel)) return null
  return classification
}

/** Every attended matter must pass membership, clearance and tombstone. Label is the max. */
export async function visibleCheckout(
  caller: Caller,
  matterIds: string[],
  rowClass: unknown
): Promise<Classification | null> {
  if (!isKnownClassification(rowClass)) return null
  if (matterIds.length === 0) {
    if (!within(rowClass, caller.clearanceLevel)) return null
    return rowClass
  }
  let classification: Classification = rowClass
  for (const matterId of matterIds) {
    const one = await visibleMatter(caller, matterId, rowClass)
    if (!one) return null
    classification = maxClass(classification, one)
  }
  if (!within(classification, caller.clearanceLevel)) return null
  return classification
}

function hearingPriority(scheduledAtMs: number, nowMs: number): NotifyPriority {
  const delta = scheduledAtMs - nowMs
  if (delta <= 48 * 60 * 60 * 1000) return "high"
  return "normal"
}

async function scan(
  collection: string,
  firmId: string,
  orderField: string
): Promise<Array<{ id: string; data: DocumentData }>> {
  const snap = await adminDb()
    .collection(collection)
    .where("firmId", "==", firmId)
    .orderBy(orderField, "desc")
    .limit(SCAN_CAP)
    .get()
  return snap.docs.map((d) => ({ id: d.id, data: d.data() }))
}

function attendedIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const id of raw) {
    if (typeof id === "string" && id !== "" && !out.includes(id)) out.push(id)
  }
  return out
}

/** Derive the caller's in-app notices from existing producer rows. No producer hooks. */
export async function deriveNotices(caller: Caller, nowMs: number): Promise<DerivedNotice[]> {
  const out: DerivedNotice[] = []

  for (const row of await scan("events", caller.firmId, "occurredAt")) {
    const name = row.data.name
    if (typeof name !== "string" || !DRAFT_EVENTS.has(name)) continue
    const payload = row.data.payload
    if (payload === null || typeof payload !== "object") continue
    const matterId = (payload as { matterId?: unknown }).matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await visibleMatter(caller, matterId, row.data.classification)
    if (!classification) continue
    const occurredAtMs = msOf(row.data.occurredAt) ?? nowMs
    const priority: NotifyPriority = name === "draft.approved" ? "normal" : "low"
    const title = name === "draft.approved" ? "Draft approved" : name === "draft.gated" ? "Draft gated" : "Draft updated"
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "draft", row.id),
      kind: "draft",
      priority,
      title,
      matterId,
      matterIds: [matterId],
      sourceId: row.id,
      classification,
      occurredAtMs,
    })
  }

  for (const row of await scan(COURT_APPEARANCES_COLLECTION, caller.firmId, "scheduledAt")) {
    if (row.data.briefHolderId !== caller.uid) continue
    const matterId = row.data.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await visibleMatter(caller, matterId, row.data.classification)
    if (!classification) continue
    const scheduledAtMs = msOf(row.data.scheduledAt)
    if (scheduledAtMs === null) continue
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "hearing", row.id),
      kind: "hearing",
      priority: hearingPriority(scheduledAtMs, nowMs),
      title: "Hearing scheduled",
      matterId,
      matterIds: [matterId],
      sourceId: row.id,
      classification,
      occurredAtMs: scheduledAtMs,
    })
  }

  for (const row of await scan(COURT_PRESENCE_EVENTS_COLLECTION, caller.firmId, "at")) {
    if (row.data.type !== "court.checkout") continue
    if (row.data.advocateId !== caller.uid) continue
    const matterIds = attendedIds(row.data.casesAttended)
    const classification = await visibleCheckout(caller, matterIds, row.data.classification)
    if (!classification) continue
    const occurredAtMs = msOf(row.data.at) ?? msOf(row.data.outTime) ?? nowMs
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "court_checkout", row.id),
      kind: "court_checkout",
      priority: "normal",
      title: "Court check-out recorded",
      matterId: matterIds[0] ?? null,
      matterIds,
      sourceId: row.id,
      classification,
      occurredAtMs,
    })
  }

  for (const row of await scan("follow_ups", caller.firmId, "dueOn")) {
    const kind = row.data.kind
    const hasDue = typeof row.data.dueOn === "string" || typeof row.data.deadline === "string"
    if (kind !== "limitation_alert" && !hasDue) continue
    if (row.data.status === "resolved") continue
    const matterId = row.data.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await visibleMatter(caller, matterId, row.data.classification)
    if (!classification) continue
    const occurredAtMs = msOf(row.data.dueOn) ?? msOf(row.data.deadline) ?? msOf(row.data.createdAt) ?? nowMs
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "deadline", row.id),
      kind: "deadline",
      priority: "high",
      title: "Deadline approaching",
      matterId,
      matterIds: [matterId],
      sourceId: row.id,
      classification,
      occurredAtMs,
    })
  }

  out.sort((a, b) => b.occurredAtMs - a.occurredAtMs || a.notificationId.localeCompare(b.notificationId))
  return out
}
