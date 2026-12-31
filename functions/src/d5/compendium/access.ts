import type { Classification } from "@/platform/p1/types"
import { visibleTo } from "@/platform/library/citationView"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { checkPermission } from "../../p5/permission"

export const badQuery = () => new HttpError(400, "invalid_query")
export const notFound = () => new HttpError(404, "not_found") // m20-404

export function parseId(value: unknown): string {
  if (!isSafeDocId(value)) throw badQuery()
  return value
}

export async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
  const decision = await checkPermission(caller, "research", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw notFound()
}

export function withinClearance(classification: Classification, clearance: Classification): boolean {
  return visibleTo(clearance, classification)
}

export async function loadMatterLabel(caller: Caller, matterId: string): Promise<Classification> {
  recordOperationMatter(matterId)
  await requireResearch(caller, matterId)
  const snap = await adminDb().collection("matters").doc(matterId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId) throw notFound()
  if (!isKnownClassification(data.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(data.classification)) throw notFound()
  return data.classification
}
