import type { Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { HttpResult, IdempotencyScope, ReplayAccessHook } from "../../http/idempotency"
import type { Role } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import {
  activeMember,
  effectiveDraftLabel,
  foldMatterLabels,
  loadMatterLabel,
  requireTargetMatter,
  storedLabel,
  type LabelCache,
} from "./access"
import { loadArtifactText } from "./catalog"
import { maxClassification } from "../knowledge/classify"
import { parseArtifactRef } from "./search"
import type { ArtifactType } from "./types"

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

/** Live access checks for reuseArtifact idempotency replay (module hook; see idempotency replayAccessHook). */
export async function revalidateReuseArtifactReplay(scope: IdempotencyScope): Promise<void> {
  const caller = await callerForReplay(scope)
  if (caller === null) throw notFoundErr()
  const body = scope.body
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw notFoundErr()
  const data = body as Record<string, unknown>
  const { artifactType, artifactId, targetMatterId } = parseArtifactRef(data)
  const targetLabel = await requireTargetMatter(caller, targetMatterId)
  let loaded: Awaited<ReturnType<typeof loadArtifactText>>
  try {
    loaded = await loadArtifactText(caller, artifactType, artifactId)
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    throw notFoundErr()
  }
  const sourceMatterId = loaded.matterIds.find((id) => id !== targetMatterId) ?? loaded.matterIds[0]
  if (!sourceMatterId || !(await activeMember(caller, sourceMatterId))) throw notFoundErr()
  await loadMatterLabel(caller, sourceMatterId)
  const cache: LabelCache = new Map()
  const sourceLabel = await effectiveArtifactLabel(caller, artifactType, artifactId, loaded.row, loaded.matterIds, cache)
  if (sourceLabel === null) throw notFoundErr()
  if (rankOf(targetLabel) < rankOf(sourceLabel)) throw notFoundErr()
  void artifactId
}

async function effectiveArtifactLabel(
  caller: { uid: string; firmId: string; role: Role; clearanceLevel: Classification },
  artifactType: ArtifactType,
  artifactId: string,
  row: Record<string, unknown>,
  matterIds: string[],
  cache: LabelCache
): Promise<Classification | null> {
  const stored = storedLabel(row)
  if (stored === null) return null
  if (artifactType === "argument_set") {
    const maxCit =
      typeof row.maxCitationClassification === "string" ? storedLabel({ classification: row.maxCitationClassification }) : stored
    const merged = maxCit !== null ? maxClassification(stored, maxCit) : stored
    return foldMatterLabels(caller, matterIds, merged, cache)
  }
  if (artifactType === "draft") return effectiveDraftLabel(caller, artifactId, row, cache)
  return foldMatterLabels(caller, matterIds, stored, cache)
}

function notFoundErr(): HttpError {
  return new HttpError(404, "not_found")
}

export const internalDiscoveryReuseReplayHook: ReplayAccessHook = async (
  _tx: Transaction,
  scope: IdempotencyScope,
  response: HttpResult
): Promise<"replay" | "not_found" | "clearance"> => {
  if (scope.route !== "POST /api/d5/internal-discovery/reuseArtifact") return "replay"
  try {
    const stored = response.body.classification
    if (isKnownClassification(stored) && scope.clearanceLevel !== undefined && rankOf(stored) > rankOf(scope.clearanceLevel)) {
      return "clearance"
    }
    await revalidateReuseArtifactReplay(scope)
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