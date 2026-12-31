/**
 * L3.5 access: research permission, live membership, live matter labels.
 * Missing membership denies. Missing `active` on an existing row means active.
 * Access denials map to 404 not_found. Never leak matterId or classification.
 */
import type { Classification } from "@/platform/p1/types"
import type { DocumentData } from "firebase-admin/firestore"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { checkPermission } from "../../p5/permission"
import { loadMatterLabel, notFound, parseId, requireResearch, withinClearance, badQuery } from "../compendium/access"
import { membershipIsActive } from "../internalDiscovery/membership"
import { maxClassification } from "../knowledge/classify"
import { UNREPORTED_KINDS, UNREPORTED_SCOPES, type UnreportedKind, type UnreportedScope } from "./types"

export { membershipIsActive, notFound, parseId, requireResearch, withinClearance, loadMatterLabel, badQuery, maxClassification }

const RESEARCH_ROLES = new Set(["partner", "associate"])

export function labelled(value: unknown): Classification | null {
  return isKnownClassification(value) ? value : null
}

export async function requireUnreportedRead(caller: Caller, matterId?: string): Promise<void> {
  if (!RESEARCH_ROLES.has(caller.role)) throw notFound()
  await requireResearch(caller, matterId)
}

/** Firm-wide write is partner-only. Matter-bound write is partner or associate with research. */
export async function requireUnreportedWrite(caller: Caller, scope: UnreportedScope, matterId: string | null): Promise<void> {
  if (!RESEARCH_ROLES.has(caller.role)) throw notFound()
  if (scope === "firm") {
    if (caller.role !== "partner") throw notFound()
    const decision = await checkPermission(caller, "research")
    if (decision.allow) return
    if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
    throw notFound()
  }
  if (matterId === null) throw badQuery()
  await requireResearch(caller, matterId)
}

export async function activeMember(caller: Caller, matterId: string): Promise<boolean> {
  if (!isSafeDocId(matterId)) return false
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) return false
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) return false
  return membershipIsActive(row)
}

export function asScope(value: unknown): UnreportedScope | null {
  return typeof value === "string" && (UNREPORTED_SCOPES as readonly string[]).includes(value) ? (value as UnreportedScope) : null
}

export function asKind(value: unknown): UnreportedKind | null {
  return typeof value === "string" && (UNREPORTED_KINDS as readonly string[]).includes(value) ? (value as UnreportedKind) : null
}

/** Firm-wide requires explicit scope "firm" and a present matterId === null. Missing field fails closed. */
export async function scopeAllows(caller: Caller, row: DocumentData): Promise<boolean> {
  const scope = asScope(row.scope)
  if (scope === "firm") return Object.hasOwn(row, "matterId") && row.matterId === null
  if (scope === "matter") {
    if (typeof row.matterId !== "string") return false
    if (!(await activeMember(caller, row.matterId))) return false
    try {
      await loadMatterLabel(caller, row.matterId)
      return true
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return false
      throw err
    }
  }
  return false
}

export async function liveMatterLabel(caller: Caller, matterId: string): Promise<Classification | null> {
  try {
    recordOperationMatter(matterId)
    const snap = await adminDb().collection("matters").doc(matterId).get()
    const data = snap.data()
    if (!data || data.firmId !== caller.firmId) return null
    if (data.deleted === true || data.tombstoned === true || data.status === "deleted") return null
    return await loadMatterLabel(caller, matterId)
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null
    throw err
  }
}

/** Strictest of stored label and live matter. Missing/unknown denies (null). */
export async function effectiveJudgmentLabel(caller: Caller, row: DocumentData): Promise<Classification | null> {
  const stored = labelled(row.classification)
  if (stored === null) return null
  const scope = asScope(row.scope)
  if (scope === "firm") {
    if (!(Object.hasOwn(row, "matterId") && row.matterId === null)) return null
    return stored
  }
  if (scope !== "matter" || typeof row.matterId !== "string") return null
  const matter = await liveMatterLabel(caller, row.matterId)
  if (matter === null) return null
  return maxClassification(stored, matter)
}
