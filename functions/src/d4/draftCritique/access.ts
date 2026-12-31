import type { Classification } from "@/platform/p1/types"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../drafts"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { checkPermission } from "../../p5/permission"
import { CRITIQUE_KINDS, NON_DRAFT_CRITIQUE_KINDS, type CritiqueKind } from "./types"

export const badQuery = () => new HttpError(400, "invalid_query")
export const notFound = () => new HttpError(404, "not_found")

export function withinClearance(classification: Classification, clearance: Classification): boolean {
  return isKnownClassification(classification) && rankOf(clearance) >= rankOf(classification)
}

export function labelled(value: unknown): Classification | null {
  return isKnownClassification(value) ? value : null
}

export function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (isKnownClassification(label) && rankOf(label) > rankOf(best)) best = label
  }
  return best
}

export function neverLower(prior: Classification | null, next: Classification): Classification {
  if (prior === null) return next
  return rankOf(prior) >= rankOf(next) ? prior : next
}

export function parseId(value: unknown): string {
  if (!isSafeDocId(value)) throw badQuery()
  return value
}

export function parseKind(value: unknown): CritiqueKind {
  if (typeof value !== "string" || !(CRITIQUE_KINDS as readonly string[]).includes(value)) throw badQuery()
  return value as CritiqueKind
}

export function isNonDraftKind(value: unknown): boolean {
  return typeof value === "string" && (NON_DRAFT_CRITIQUE_KINDS as readonly string[]).includes(value)
}

export async function requireDraftRead(caller: Caller, matterId: string): Promise<void> {
  recordOperationMatter(matterId)
  const decision = await checkPermission(caller, "draft.read", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw notFound()
}

export async function memberActive(caller: Caller, matterId: string): Promise<boolean> {
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) return false
  const row = snap.data()
  if (row?.active === false) return false
  return true
}

export async function loadMatterLabel(caller: Caller, matterId: string): Promise<Classification> {
  await requireDraftRead(caller, matterId)
  if (!(await memberActive(caller, matterId))) throw notFound()
  const snap = await adminDb().collection("matters").doc(matterId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId) throw notFound()
  const label = labelled(data.classification)
  if (label === null) throw notFound()
  if (!withinClearance(label, caller.clearanceLevel)) throw notFound()
  if (data.deleted === true || data.tombstoned === true || data.status === "deleted") throw notFound()
  return label
}

export async function readDraftBody(
  caller: Caller,
  draftId: string
): Promise<{ text: string; classification: Classification; matterId: string; version: number; documentTypeId: string }> {
  let loaded: Awaited<ReturnType<typeof loadDraftForCaller>>
  try {
    loaded = await loadDraftForCaller(caller, draftId, "draft.read")
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
  const { draft } = loaded
  if (typeof draft.matterId !== "string") throw notFound()
  if (!(await memberActive(caller, draft.matterId))) throw notFound()
  const version = typeof draft.currentVersion === "number" ? draft.currentVersion : 1
  const row = (await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()).data()
  if (!row || row.firmId !== caller.firmId || typeof row.body !== "string") throw notFound()
  const draftLabel = labelled(draft.classification)
  const versionLabel = labelled(row.classification)
  if (draftLabel === null || versionLabel === null) throw notFound()
  const live = maxClassification(draftLabel, versionLabel)
  if (!withinClearance(live, caller.clearanceLevel)) throw notFound()
  const documentTypeId = typeof draft.documentTypeId === "string" ? draft.documentTypeId : ""
  return { text: row.body, classification: live, matterId: draft.matterId, version, documentTypeId }
}

export async function readDraftVersion(caller: Caller, draftId: string): Promise<number> {
  let loaded: Awaited<ReturnType<typeof loadDraftForCaller>>
  try {
    loaded = await loadDraftForCaller(caller, draftId, "draft.read")
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
  const { draft } = loaded
  if (typeof draft.matterId !== "string") throw notFound()
  if (!(await memberActive(caller, draft.matterId))) throw notFound()
  return typeof draft.currentVersion === "number" ? draft.currentVersion : 1
}

export async function liveDraftLabel(firmId: string, draftId: string): Promise<Classification | null> {
  if (!isSafeDocId(draftId)) return null
  const row = (await adminDb().collection("drafts").doc(draftId).get()).data()
  if (!row || row.firmId !== firmId) return null
  if (row.deleted === true || row.status === "deleted") return null
  const header = labelled(row.classification)
  if (header === null) return null
  const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
  const versionRow = (await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()).data()
  if (!versionRow || versionRow.firmId !== firmId) return null
  const versionLabel = labelled(versionRow.classification)
  if (versionLabel === null) return null
  return maxClassification(header, versionLabel)
}
