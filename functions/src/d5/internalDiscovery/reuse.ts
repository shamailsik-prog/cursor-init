import { adminDb } from "../../admin"
import { maskOutboundPII } from "@/platform/p1/maskOutboundPII"
import type { Classification } from "@/platform/p1/types"
import { exportBytes } from "../../d4/contractMaker/exportBinary"
import { HttpError } from "../../http/errors"
import type { CallAudit, Data, Session } from "../../p5/common"
import { rankOf } from "../../p5/classification"
import { notFound } from "../compendium/access"
import { markUnverifiedExcerpt, maxClassification } from "../knowledge/classify"
import {
  type LabelCache,
  activeMember,
  effectiveDraftLabel,
  foldMatterLabels,
  loadMatterLabel,
  requireResearch,
  requireTargetMatter,
  storedLabel,
} from "./access"
import { refuseArtifactExistenceLeak } from "./errors"
import { loadArtifactText } from "./catalog"
import { parseArtifactRef } from "./search"
import { REVIEW_BANNER, type ArtifactType, type ReuseResult } from "./types"

function parseDownload(data: Data): boolean {
  if (data.download === "1" || data.download === "true" || data.format === "txt") return true
  return false
}

async function effectiveSourceLabel(
  caller: Session["caller"],
  artifactType: ArtifactType,
  artifactId: string,
  row: Record<string, unknown>,
  matterIds: string[]
): Promise<Classification | null> {
  const cache: LabelCache = new Map()
  if (artifactType === "draft") {
    return effectiveDraftLabel(caller, artifactId, row, cache)
  }
  const stored = storedLabel(row)
  if (stored === null) return null
  if (artifactType === "argument_set") {
    const maxCit =
      typeof row.maxCitationClassification === "string" ? storedLabel({ classification: row.maxCitationClassification }) : stored
    const merged = maxCit !== null ? maxClassification(stored, maxCit) : stored
    return foldMatterLabels(caller, matterIds, merged, cache)
  }
  return foldMatterLabels(caller, matterIds, stored, cache)
}

export async function reuseArtifactHandler(session: Session, data: Data, audit: CallAudit): Promise<ReuseResult> {
  const { caller } = session
  audit.firmId = caller.firmId
  const { artifactType, artifactId, targetMatterId } = parseArtifactRef(data)
  refuseUnknownReuseFormat(data)
  const targetLabel = await requireTargetMatter(caller, targetMatterId)
  let loaded: Awaited<ReturnType<typeof loadArtifactText>>
  try {
    loaded = await loadArtifactText(caller, artifactType, artifactId)
  } catch (err) {
    refuseArtifactExistenceLeak(err)
  }
  const sourceMatterId = loaded.matterIds.find((id) => id !== targetMatterId) ?? loaded.matterIds[0]
  if (!sourceMatterId || typeof sourceMatterId !== "string") throw notFound()
  await requireResearch(caller, sourceMatterId)
  await loadMatterLabel(caller, sourceMatterId)
  const sourceLabel = await effectiveSourceLabel(caller, artifactType, artifactId, loaded.row, loaded.matterIds)
  if (sourceLabel === null) throw notFound()
  if (rankOf(targetLabel) < rankOf(sourceLabel)) throw notFound()
  if (!(await activeMember(caller, sourceMatterId))) throw notFound()
  const excerptLabel = maxClassification(sourceLabel, targetLabel)
  audit.classification = excerptLabel
  audit.target = `matters/${targetMatterId}/internal-discovery/${artifactType}/${artifactId}`
  const partyNames: string[] = []
  const masked = markUnverifiedExcerpt(maskOutboundPII(loaded.text, { partyNames }).masked.trim())
  const download = parseDownload(data)
  const base: ReuseResult = {
    artifactType,
    artifactId,
    sourceMatterId,
    targetMatterId,
    matterIds: [targetMatterId, sourceMatterId],
    classification: excerptLabel,
    maskedText: masked,
    reviewRequired: true,
    lawyerReviewBanner: REVIEW_BANNER,
    format: download ? "txt_download" : "text",
  }
  await adminDb().runTransaction(async (tx) => {
    await audit.stage(tx, "allow", "ok")
  })
  audit.committed()
  if (download) {
    const title = `internal-precedent-${artifactId}`
    const exportBody = markUnverifiedExcerpt(`${REVIEW_BANNER}\n\n${masked}`)
    const { bytes, extension } = exportBytes("pdf", title, exportBody)
    return {
      ...base,
      bytesBase64: bytes.toString("base64"),
      filename: `${title}.${extension}`,
      format: "txt_download",
    }
  }
  return base
}

/** Guard download format parse without throwing on unknown format keys from clients */
export function refuseUnknownReuseFormat(data: Data): void {
  if (data.format !== undefined && data.format !== null && data.format !== "" && data.format !== "txt" && data.format !== "pdf") {
    throw new HttpError(400, "invalid_format")
  }
}