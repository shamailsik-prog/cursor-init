import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { checkPermission, requirePermission } from "../../p5/permission"
import { styleProfileDocId } from "./ids"
import type { StyleProfileScope } from "./types"

export const badRequest = (code: string) => new HttpError(400, code)
export const notFound = () => new HttpError(404, "not_found")

export function withinClearance(classification: Classification, clearance: Classification): boolean {
  return isKnownClassification(classification) && rankOf(clearance) >= rankOf(classification)
}

export async function requireDoctypeRead(caller: Caller): Promise<void> {
  const decision = await checkPermission(caller, "doctype.read")
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw new HttpError(403, decision.reason.replaceAll("-", "_"))
}

export async function requireTemplateManage(caller: Caller): Promise<void> {
  try {
    await requirePermission(caller, "template.manage")
  } catch (err) {
    if (err instanceof HttpError && err.status === 403) throw err
    throw err
  }
}

export function parseScope(value: unknown): StyleProfileScope {
  if (value === "firm" || value === "partner") return value
  throw badRequest("invalid_scope")
}

export function parsePartnerUserId(scope: StyleProfileScope, value: unknown, caller: Caller): string | null {
  if (scope === "firm") return null
  if (typeof value !== "string" || !isSafeDocId(value)) throw badRequest("invalid_partner_user")
  if (value !== caller.uid) throw notFound()
  return value
}

/** Partner-scope reads are owner-only over HTTP (matches Firestore rules). */
export function requirePartnerScopeOwner(caller: Caller, scope: StyleProfileScope, partnerUserId: string | null): void {
  if (scope === "partner" && partnerUserId !== caller.uid) throw notFound()
}

export function profileRef(firmId: string, scope: StyleProfileScope, partnerUserId: string | null) {
  const id = styleProfileDocId(firmId, scope, partnerUserId)
  return adminDb().collection("firm_style_profiles").doc(id)
}

export async function loadProfileRow(caller: Caller, profileId: string) {
  if (!isSafeDocId(profileId)) throw notFound()
  const snap = await adminDb().collection("firm_style_profiles").doc(profileId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId) throw notFound()
  if (!isKnownClassification(row.classification)) throw notFound()
  if (!withinClearance(row.classification, caller.clearanceLevel)) throw notFound()
  return { ref: snap.ref, row }
}

export function profileScopeOf(row: { scope?: unknown; partnerUserId?: unknown }): StyleProfileScope {
  return row.scope === "partner" ? "partner" : "firm"
}

/** Firm-scope edits require template.manage; partner-scope edits only by the profile owner. */
export async function requireProfileEditor(caller: Caller, row: { scope?: unknown; partnerUserId?: unknown }): Promise<void> {
  const scope = profileScopeOf(row)
  if (scope === "firm") {
    await requireTemplateManage(caller)
    return
  }
  if (caller.role !== "partner") throw notFound()
  const owner = typeof row.partnerUserId === "string" ? row.partnerUserId : ""
  if (owner !== caller.uid) throw notFound()
}