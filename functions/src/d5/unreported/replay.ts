/**
 * L3.5 replay revalidation. A stored 2xx is re-checked against live role, firm,
 * membership, matter deletion, and live labels before content is returned.
 * Access denials map to 404 and leak neither matterId nor classification.
 */
import type { Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { HttpResult, IdempotencyScope, ReplayAccessHook } from "../../http/idempotency"
import type { Role } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import {
  activeMember,
  asScope,
  effectiveJudgmentLabel,
  liveMatterLabel,
  notFound,
  parseId,
  requireUnreportedRead,
  requireUnreportedWrite,
  withinClearance,
} from "./access"
import { loadJudgmentForCaller } from "./ops"

async function callerForReplay(scope: IdempotencyScope): Promise<{
  uid: string
  firmId: string
  role: Role
  clearanceLevel: Classification
} | null> {
  const snap = await adminDb().collection("users").doc(scope.uid).get()
  const row = snap.data()
  if (!row || row.firmId !== scope.firmId) return null
  if (typeof row.role !== "string" || !isKnownClassification(row.clearanceLevel)) return null
  return { uid: scope.uid, firmId: scope.firmId, role: row.role as Role, clearanceLevel: row.clearanceLevel }
}

function asData(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw notFound()
  return body as Record<string, unknown>
}

export async function revalidateUnreportedReplay(scope: IdempotencyScope, response?: HttpResult): Promise<void> {
  const caller = await callerForReplay(scope)
  if (caller === null) throw notFound()
  const data = asData(scope.body)
  if (scope.route.endsWith("/extractJudgmentMeta")) {
    const scopeVal = asScope(data.scope)
    const matterId = typeof data.matterId === "string" && data.matterId !== "" ? parseId(data.matterId) : null
    if (scopeVal === "firm") {
      await requireUnreportedWrite(caller, "firm", null)
      return
    }
    await requireUnreportedRead(caller, matterId ?? undefined)
    if (matterId) {
      if (!(await activeMember(caller, matterId))) throw notFound()
      const matter = await liveMatterLabel(caller, matterId)
      if (matter === null || !withinClearance(matter, caller.clearanceLevel)) throw notFound()
    }
    return
  }
  if (scope.route.endsWith("/uploadUnreported") || scope.route.endsWith("/exportUnreportedCitation")) {
    const fromBody = typeof data.judgmentId === "string" ? data.judgmentId : null
    const fromStored =
      response && typeof response.body.judgmentId === "string" ? response.body.judgmentId : null
    const judgmentId = fromBody ?? fromStored
    if (judgmentId) {
      await requireUnreportedRead(caller)
      await loadJudgmentForCaller(caller, parseId(judgmentId))
      return
    }
    if (scope.route.endsWith("/uploadUnreported")) {
      const scopeVal = asScope(data.scope)
      if (scopeVal === null) throw notFound()
      const matterId =
        scopeVal === "firm"
          ? null
          : typeof data.matterId === "string"
            ? parseId(data.matterId)
            : null
      await requireUnreportedWrite(caller, scopeVal, matterId)
      if (matterId) {
        if (!(await activeMember(caller, matterId))) throw notFound()
        const matter = await liveMatterLabel(caller, matterId)
        if (matter === null || !withinClearance(matter, caller.clearanceLevel)) throw notFound()
      }
      return
    }
    throw notFound()
  }
  throw notFound()
}

export const unreportedReplayHook: ReplayAccessHook = async (
  _tx: Transaction,
  scope: IdempotencyScope,
  response: HttpResult
): Promise<"replay" | "not_found" | "clearance"> => {
  if (!scope.route.startsWith("POST /api/d5/unreported/")) return "replay"
  try {
    const stored = response.body.classification
    if (isKnownClassification(stored) && scope.clearanceLevel !== undefined && rankOf(stored) > rankOf(scope.clearanceLevel)) {
      return "clearance"
    }
    await revalidateUnreportedReplay(scope, response)
    return "replay"
  } catch (err) {
    if (err instanceof HttpError) {
      if (err.status === 503) throw err
      if (err.status === 403 && err.code === "clearance") return "clearance"
      return "not_found"
    }
    return "not_found"
  }
}
