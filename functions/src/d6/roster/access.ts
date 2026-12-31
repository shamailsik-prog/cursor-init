/**
 * L2.2 access. Permission and clearance run before any write.
 * Access refusals are 404 so existence is not leaked. 503 stays 503.
 */
import type { Classification } from "@/platform/p1/types"
import type { DocumentData } from "firebase-admin/firestore"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, usersRef } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { membershipIsActive } from "../../d5/internalDiscovery/membership"
import { ROSTER_ROLES, type RosterRole } from "./types"

export const bad = () => new HttpError(400, "invalid_body")
export const badQuery = () => new HttpError(400, "invalid_query")
export const notFound = () => new HttpError(404, "not_found")

const STAFF = new Set(["partner", "associate", "clerk", "intern"])

export function withinClearance(label: Classification, clearance: Classification): boolean {
  return isKnownClassification(label) && isKnownClassification(clearance) && rankOf(clearance) >= rankOf(label)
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

export function parseRole(value: unknown): RosterRole {
  if (typeof value !== "string" || !(ROSTER_ROLES as readonly string[]).includes(value)) throw bad()
  return value as RosterRole
}

export function markId(firmId: string, matterId: string, advocateId: string): string {
  return `${firmId}__${matterId}__${advocateId}`
}

async function mapPermission(run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
}

async function permitRead(caller: Caller, matterId: string): Promise<void> {
  await mapPermission(() => requirePermission(caller, "court.appearance.read", matterId))
}

async function permitWrite(caller: Caller, matterId: string): Promise<void> {
  await mapPermission(() => requirePermission(caller, "court.appearance.write", matterId))
}

export async function memberActive(firmId: string, matterId: string, uid: string): Promise<boolean> {
  if (!isSafeDocId(matterId) || !isSafeDocId(uid)) return false
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).get()
  if (!snap.exists) return false
  const row = snap.data()
  if (!row || row.firmId !== firmId || row.matterId !== matterId || row.userId !== uid) return false
  return membershipIsActive(row)
}

export async function loadMatterLabel(caller: Caller, matterId: string): Promise<Classification> {
  await permitRead(caller, matterId)
  if (!(await memberActive(caller.firmId, matterId, caller.uid))) throw notFound()
  const [matterSnap, tombSnap] = await Promise.all([
    adminDb().collection("matters").doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
  ])
  if (isTombstoneFor(tombSnap.data(), caller.firmId, matterId)) throw notFound()
  const data = matterSnap.data()
  if (!data || data.firmId !== caller.firmId) throw notFound()
  if (data.deleted === true || data.tombstoned === true || data.status === "deleted") throw notFound()
  const label = labelled(data.classification)
  if (label === null) throw notFound()
  if (!withinClearance(label, caller.clearanceLevel)) throw notFound()
  return label
}

/** Partner write gate. Runs before any roster write. */
export async function requirePartnerMark(caller: Caller, matterId: string): Promise<Classification> {
  if (caller.role !== "partner") throw notFound()
  await permitWrite(caller, matterId)
  return loadMatterLabel(caller, matterId)
}

export async function requireReadableMatter(caller: Caller, matterId: string): Promise<Classification> {
  return loadMatterLabel(caller, matterId)
}

export async function advocateCleared(
  caller: Caller,
  advocateId: string,
  matterId: string,
  matterLabel: Classification
): Promise<{ initials: string; clearanceLevel: Classification }> {
  if (!isSafeDocId(advocateId)) throw bad()
  const user = (await usersRef().doc(advocateId).get()).data()
  if (!user || user.firmId !== caller.firmId || user.active !== true) throw notFound()
  if (typeof user.role !== "string" || !STAFF.has(user.role)) throw notFound()
  const clearance = labelled(user.clearanceLevel)
  if (clearance === null || !withinClearance(matterLabel, clearance)) throw notFound()
  if (!(await memberActive(caller.firmId, matterId, advocateId))) throw notFound()
  const raw = user.initials
  if (typeof raw !== "string" || !/^[A-Za-z]{1,6}$/.test(raw)) throw new HttpError(422, "initials_not_on_profile")
  return { initials: raw.toUpperCase(), clearanceLevel: clearance }
}

export function storedMarkLabel(row: DocumentData): Classification | null {
  if (row.status !== "active") return null
  if (typeof row.role !== "string" || !(ROSTER_ROLES as readonly string[]).includes(row.role)) return null
  return labelled(row.classification)
}

export function appearanceLabel(row: DocumentData): Classification | null {
  return labelled(row.classification)
}
