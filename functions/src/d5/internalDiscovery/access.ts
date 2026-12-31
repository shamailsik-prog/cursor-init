import type { Classification } from "@/platform/p1/types"
import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { versionId } from "../../d4/drafts"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { loadMatterLabel, notFound, parseId, requireResearch, withinClearance, badQuery } from "../compendium/access"
import { maxClassification } from "../knowledge/classify"
import { membershipIsActive } from "./membership"
import { MAX_SOURCE_MATTERS } from "./types"

export { membershipIsActive } from "./membership"

export { badQuery, notFound, parseId, requireResearch, withinClearance, loadMatterLabel }

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export function parseTargetMatter(value: unknown): string {
  return parseId(value)
}

export function parseQueryText(value: unknown): string {
  if (typeof value !== "string") throw badQuery()
  const q = value.trim()
  if (q.length < 2 || q.length > 400 || CONTROL.test(q)) throw badQuery()
  return q
}

export async function requireTargetMatter(caller: Caller, matterId: string): Promise<Classification> {
  recordOperationMatter(matterId)
  await requireResearch(caller, matterId)
  if (!(await activeMember(caller, matterId))) throw notFound()
  return loadMatterLabel(caller, matterId)
}

export async function activeMember(caller: Caller, matterId: string): Promise<boolean> {
  if (!isSafeDocId(matterId)) return false
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) return false
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) return false
  return membershipIsActive(row)
}

/** Matter ids the caller may read as an active member (bounded). Partners still need membership for matter-scoped artefacts. */
export async function accessibleMatterIds(caller: Caller, excludeMatterId: string): Promise<string[]> {
  const snap = await adminDb()
    .collection("matter_members")
    .where("firmId", "==", caller.firmId)
    .where("userId", "==", caller.uid)
    .limit(MAX_SOURCE_MATTERS + 5)
    .get()
  const out: string[] = []
  for (const doc of snap.docs) {
    const row = doc.data()
    if (!membershipIsActive(row)) continue
    const matterId = typeof row.matterId === "string" ? row.matterId : ""
    if (!isSafeDocId(matterId) || matterId === excludeMatterId) continue
    if (!out.includes(matterId)) out.push(matterId)
    if (out.length >= MAX_SOURCE_MATTERS) break
  }
  return out
}

export type LabelCache = Map<string, Classification | null>

export async function liveMatterLabel(caller: Caller, matterId: string, cache: LabelCache): Promise<Classification | null> {
  if (cache.has(matterId)) return cache.get(matterId) ?? null
  let live: Classification | null = null
  try {
    live = await loadMatterLabel(caller, matterId)
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) live = null
    else throw err
  }
  cache.set(matterId, live)
  return live
}

export function storedLabel(row: DocumentData): Classification | null {
  return isKnownClassification(row.classification) ? row.classification : null
}

export async function foldMatterLabels(
  caller: Caller,
  matterIds: readonly string[],
  stored: Classification | null,
  cache: LabelCache
): Promise<Classification | null> {
  if (stored === null) return null
  const parts: Classification[] = [stored]
  for (const matterId of matterIds) {
    const live = await liveMatterLabel(caller, matterId, cache)
    if (live === null) return null
    parts.push(live)
  }
  return maxClassification(...parts)
}

export function pickSourceMatter(row: DocumentData, matterIds: readonly string[], exclude: string): string | null {
  for (const id of matterIds) {
    if (id !== exclude) return id
  }
  const single = typeof row.matterId === "string" ? row.matterId : ""
  if (single !== "" && single !== exclude) return single
  return null
}

export function noteMatterIds(note: DocumentData): string[] {
  return Array.isArray(note.matterIds) ? note.matterIds.filter((id): id is string => typeof id === "string" && isSafeDocId(id)) : []
}

export async function visibleResearchNote(caller: Caller, note: DocumentData): Promise<boolean> {
  if (note.firmId !== caller.firmId) return false
  const label = storedLabel(note)
  if (label === null || !withinClearance(label, caller.clearanceLevel)) return false
  const matterIds = noteMatterIds(note)
  if (matterIds.length === 0) return note.createdBy === caller.uid
  for (const matterId of matterIds) {
    if (await activeMember(caller, matterId)) return true
  }
  return false
}

export async function visibleArgumentSet(caller: Caller, row: DocumentData): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  const label = storedLabel(row)
  const maxCit = isKnownClassification(row.maxCitationClassification) ? row.maxCitationClassification : label
  const effective = label !== null && maxCit !== null ? maxClassification(label, maxCit) : null
  if (effective === null || !withinClearance(effective, caller.clearanceLevel)) return false
  const matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string") : []
  if (matterIds.length === 0 && row.createdBy === caller.uid) return true
  for (const matterId of matterIds) {
    if (await activeMember(caller, matterId)) return true
  }
  return false
}

export async function visibleCompendium(caller: Caller, row: DocumentData): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  const label = storedLabel(row)
  if (label === null || typeof row.matterId !== "string") return false
  if (!withinClearance(label, caller.clearanceLevel)) return false
  if (!(await activeMember(caller, row.matterId))) return false
  try {
    await loadMatterLabel(caller, row.matterId)
    return true
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return false
    throw err
  }
}

export async function visibleDraft(caller: Caller, row: DocumentData): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  const label = storedLabel(row)
  if (label === null || typeof row.matterId !== "string") return false
  if (!withinClearance(label, caller.clearanceLevel)) return false
  if (!(await activeMember(caller, row.matterId))) return false
  try {
    await loadMatterLabel(caller, row.matterId)
    return true
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return false
    throw err
  }
}

export async function effectiveDraftLabel(
  caller: Caller,
  draftId: string,
  row: DocumentData,
  cache: LabelCache
): Promise<Classification | null> {
  const stored = storedLabel(row)
  if (stored === null || typeof row.matterId !== "string" || !isSafeDocId(draftId)) return null
  const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
  const vSnap = await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()
  const vRow = vSnap.data()
  if (!vRow || vRow.firmId !== caller.firmId) return null
  const versionLabel = storedLabel(vRow)
  if (versionLabel === null || !withinClearance(versionLabel, caller.clearanceLevel)) return null
  const artifactLabel = maxClassification(stored, versionLabel)
  return foldMatterLabels(caller, [row.matterId], artifactLabel, cache)
}

export function updatedMs(row: DocumentData): number {
  return row.updatedAt instanceof Timestamp ? row.updatedAt.toMillis() : 0
}