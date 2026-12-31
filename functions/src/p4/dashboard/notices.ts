import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { COURT_APPEARANCES_COLLECTION, COURT_PRESENCE_EVENTS_COLLECTION } from "@/lib/court-presence/collections"
import { notificationDocId } from "../notify/derive"
import { adminDb } from "../../admin"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { PAGE_LIMIT, SCAN_CAP, type DashboardNotice, type NoticesPanel } from "./types"
import { foldMatterItem, storedLabel, withinClearance, type LabelCache, type MemberCache } from "./access"

const DRAFT_EVENTS = new Set(["draft.autosaved", "draft.gated", "draft.approved"])

function msOf(value: unknown): number | null {
  if (value instanceof Timestamp) return value.toMillis()
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

async function scan(collection: string, firmId: string, orderField: string): Promise<Array<{ id: string; data: DocumentData }>> {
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

function hearingPriority(scheduledAtMs: number, nowMs: number): "high" | "normal" {
  return scheduledAtMs - nowMs <= 48 * 60 * 60 * 1000 ? "high" : "normal"
}

/**
 * In-app notices from existing producer rows. Does not write p4_notifications.
 * Live membership (membershipIsActive) and live labels are folded per item.
 */
export async function loadNotices(caller: Caller, nowMs: number, labels: LabelCache, members: MemberCache): Promise<NoticesPanel> {
  const out: Array<DashboardNotice & { occurredAtMs: number }> = []

  for (const row of await scan("events", caller.firmId, "occurredAt")) {
    const name = row.data.name
    if (typeof name !== "string" || !DRAFT_EVENTS.has(name)) continue
    const payload = row.data.payload
    if (payload === null || typeof payload !== "object") continue
    const matterId = (payload as { matterId?: unknown }).matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await foldMatterItem(caller, matterId, storedLabel(row.data), labels, members)
    if (!classification) continue
    const occurredAtMs = msOf(row.data.occurredAt) ?? nowMs
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "draft", row.id),
      kind: "draft",
      priority: name === "draft.approved" ? "normal" : "low",
      title: name === "draft.approved" ? "Draft approved" : name === "draft.gated" ? "Draft gated" : "Draft updated",
      matterId,
      sourceId: row.id,
      classification,
      occurredAt: iso(occurredAtMs),
      occurredAtMs,
    })
  }

  for (const row of await scan(COURT_APPEARANCES_COLLECTION, caller.firmId, "scheduledAt")) {
    if (row.data.briefHolderId !== caller.uid) continue
    const matterId = row.data.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await foldMatterItem(caller, matterId, storedLabel(row.data), labels, members)
    if (!classification) continue
    const scheduledAtMs = msOf(row.data.scheduledAt)
    if (scheduledAtMs === null) continue
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "hearing", row.id),
      kind: "hearing",
      priority: hearingPriority(scheduledAtMs, nowMs),
      title: "Hearing scheduled",
      matterId,
      sourceId: row.id,
      classification,
      occurredAt: iso(scheduledAtMs),
      occurredAtMs: scheduledAtMs,
    })
  }

  for (const row of await scan(COURT_PRESENCE_EVENTS_COLLECTION, caller.firmId, "at")) {
    if (row.data.type !== "court.checkout") continue
    if (row.data.advocateId !== caller.uid) continue
    const matterIds = attendedIds(row.data.casesAttended)
    const stored = storedLabel(row.data)
    if (stored === null || !isKnownClassification(stored)) continue
    let classification = stored
    let ok = true
    for (const matterId of matterIds) {
      const folded = await foldMatterItem(caller, matterId, stored, labels, members)
      if (!folded) {
        ok = false
        break
      }
      classification = folded
    }
    if (!ok) continue
    if (matterIds.length === 0) {
      if (!withinClearance(stored, caller.clearanceLevel)) continue
    }
    const occurredAtMs = msOf(row.data.at) ?? msOf(row.data.outTime) ?? nowMs
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "court_checkout", row.id),
      kind: "court_checkout",
      priority: "normal",
      title: "Court check-out recorded",
      matterId: matterIds[0] ?? null,
      sourceId: row.id,
      classification,
      occurredAt: iso(occurredAtMs),
      occurredAtMs,
    })
  }

  for (const row of await scan("follow_ups", caller.firmId, "dueOn")) {
    const kind = row.data.kind
    const hasDue = typeof row.data.dueOn === "string" || typeof row.data.deadline === "string"
    if (kind !== "limitation_alert" && !hasDue) continue
    if (typeof row.data.status !== "string") continue
    const matterId = row.data.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await foldMatterItem(caller, matterId, storedLabel(row.data), labels, members)
    if (!classification) continue
    const occurredAtMs = msOf(row.data.dueOn) ?? msOf(row.data.deadline) ?? msOf(row.data.createdAt) ?? nowMs
    out.push({
      notificationId: notificationDocId(caller.firmId, caller.uid, "deadline", row.id),
      kind: "deadline",
      priority: "high",
      title: "Deadline approaching",
      matterId,
      sourceId: row.id,
      classification,
      occurredAt: iso(occurredAtMs),
      occurredAtMs,
    })
  }

  out.sort((a, b) => b.occurredAtMs - a.occurredAtMs || a.notificationId.localeCompare(b.notificationId))
  const truncated = out.length > PAGE_LIMIT
  const items = (truncated ? out.slice(0, PAGE_LIMIT) : out).map(({ occurredAtMs: _ms, ...rest }) => rest)
  return { items, truncated }
}
