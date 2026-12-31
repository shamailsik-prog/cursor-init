/**
 * L11.1 replay revalidation. The shared idempotency replay check does not see
 * role, inactive membership, or live draft/version labels. This hook re-runs
 * the same live checks as a fresh call before a stored critique replay is served.
 */
import { isKnownClassification } from "../../p5/classification"
import type { Caller } from "../../p5/auth"
import type { Data } from "../../p5/common"
import { loadStyleProfileForConsumer } from "../styleLearner/loadProfile"
import {
  loadMatterLabel,
  maxClassification,
  memberActive,
  notFound,
  parseId,
  parseKind,
  readDraftBody,
  requireDraftRead,
  withinClearance,
} from "./access"
import { loadCritiqueForReplay } from "./ops"
import type { Classification } from "@/platform/p1/types"

export async function revalidateDraftCritiqueReplay(caller: Caller, path: string, data: Data): Promise<void> {
  if (path.endsWith("/reviewDraft")) {
    await revalidateReview(caller, data)
    return
  }
  if (path.endsWith("/resolveCritiqueSuggestion") || path.endsWith("/exportCritique")) {
    const critiqueId = parseId(data.critiqueId)
    await loadCritiqueForReplay(caller, critiqueId)
    return
  }
  throw notFound()
}

async function revalidateReview(caller: Caller, data: Data): Promise<void> {
  const kind = parseKind(data.kind)
  const labels: Classification[] = []
  let matterId: string
  if (kind === "draft") {
    const draftId = parseId(data.draftId)
    const draft = await readDraftBody(caller, draftId)
    if (typeof data.matterId === "string" && data.matterId !== "" && data.matterId !== draft.matterId) throw notFound()
    matterId = draft.matterId
    labels.push(draft.classification)
  } else {
    matterId = parseId(data.matterId)
    if (!isKnownClassification(data.classification)) throw notFound()
    labels.push(data.classification)
  }
  await requireDraftRead(caller, matterId)
  if (!(await memberActive(caller, matterId))) throw notFound()
  labels.push(await loadMatterLabel(caller, matterId))
  const profile = await loadStyleProfileForConsumer(caller.firmId, caller.clearanceLevel, "firm", null)
  if (profile) labels.push(profile.classification)
  if (!withinClearance(maxClassification(...labels), caller.clearanceLevel)) throw notFound()
}
