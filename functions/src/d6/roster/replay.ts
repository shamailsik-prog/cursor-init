/**
 * L2.2 replay revalidation. Shared replay checks do not see inactive membership,
 * partner role, or a live matter label folded with the stored mark.
 * A refused replay is 404 and carries no matter id or classification.
 */
import type { Transaction } from "firebase-admin/firestore"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { HttpResult, IdempotencyScope, ReplayAccessHook } from "../../http/idempotency"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import type { Role } from "../../p5/auth"
import { parseId, requirePartnerMark, requireReadableMatter } from "./access"
import { loadVisibleSheet } from "./ops"
import { parseRange } from "./sheet"

async function callerForReplay(scope: IdempotencyScope): Promise<Caller | null> {
  const snap = await adminDb().collection("users").doc(scope.uid).get()
  const row = snap.data()
  if (!row || row.firmId !== scope.firmId || row.active !== true) return null
  if (typeof row.role !== "string" || !isKnownClassification(row.clearanceLevel)) return null
  return { uid: scope.uid, firmId: scope.firmId, role: row.role as Role, clearanceLevel: row.clearanceLevel }
}

export async function revalidateRosterReplay(scope: IdempotencyScope, response: HttpResult): Promise<void> {
  const caller = await callerForReplay(scope)
  if (caller === null) throw new HttpError(404, "not_found")
  const body = scope.body
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new HttpError(404, "not_found")
  const data = body as Record<string, unknown>
  if (
    scope.route === "POST /api/d6/roster/markAssociate" ||
    scope.route === "POST /api/d6/roster/unmarkAssociate" ||
    scope.route === "POST /api/d6/roster/reassignAssociate"
  ) {
    if (caller.role !== "partner") throw new HttpError(404, "not_found")
    const matterId = parseId(data.matterId)
    await requirePartnerMark(caller, matterId)
    return
  }
  if (scope.route === "POST /api/d6/roster/exportRosterSheet") {
    const range = parseRange(data.from, data.to)
    const groupBy = data.groupBy === "associate" ? "associate" : "court"
    const sheet = await loadVisibleSheet(caller, range.from, range.to, groupBy)
    const storedIds = Array.isArray(response.body.matterIds)
      ? response.body.matterIds.filter((id): id is string => typeof id === "string")
      : []
    for (const matterId of storedIds) {
      if (!sheet.matterIds.includes(matterId)) throw new HttpError(404, "not_found")
      await requireReadableMatter(caller, matterId)
    }
    return
  }
  throw new HttpError(404, "not_found")
}

export const associateRosterReplayHook: ReplayAccessHook = async (
  _tx: Transaction,
  scope: IdempotencyScope,
  response: HttpResult
): Promise<"replay" | "not_found" | "clearance"> => {
  if (!scope.route.startsWith("POST /api/d6/roster/")) return "replay"
  try {
    await revalidateRosterReplay(scope, response)
    return "replay"
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    return "not_found"
  }
}
