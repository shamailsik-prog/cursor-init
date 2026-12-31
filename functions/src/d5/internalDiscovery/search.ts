import type { CallAudit } from "../../p5/audit"
import type { Session } from "../../p5/auth"
import type { Data } from "../../p5/common"
import { isSafeDocId } from "../../p5/common"
import {
  accessibleMatterIds,
  badQuery,
  parseQueryText,
  parseTargetMatter,
  requireTargetMatter,
} from "./access"
import { scanInternalCatalog } from "./catalog"
import { queryTerms } from "./text"
import { ARTIFACT_TYPES, SEARCH_MODE, type ArtifactType } from "./types"

function parseTypes(data: Data): ArtifactType[] | null {
  const raw = data.types ?? data.artifactTypes ?? data.artifactType
  if (raw === undefined || raw === null || raw === "") return null
  const parts = typeof raw === "string" ? raw.split(",") : Array.isArray(raw) ? raw : null
  if (!parts) throw badQuery()
  const out: ArtifactType[] = []
  for (const item of parts) {
    if (typeof item !== "string") throw badQuery()
    const t = item.trim()
    if (t === "") continue
    if (!(ARTIFACT_TYPES as readonly string[]).includes(t)) throw badQuery()
    out.push(t as ArtifactType)
  }
  return out.length > 0 ? out : null
}

export async function searchInternalHandler({ caller }: Session, data: Data, audit: CallAudit) {
  audit.firmId = caller.firmId
  const targetMatterId = parseTargetMatter(data.targetMatterId ?? data.matterId)
  const query = parseQueryText(data.q ?? data.query)
  const types = parseTypes(data)
  const targetLabel = await requireTargetMatter(caller, targetMatterId)
  audit.classification = targetLabel
  audit.target = `matters/${targetMatterId}`
  const terms = queryTerms(query)
  const sourceMatters = await accessibleMatterIds(caller, targetMatterId)
  const { hits, truncated, scanned } = await scanInternalCatalog(caller, targetMatterId, terms, types, sourceMatters)
  await audit.allow()
  return {
    mode: SEARCH_MODE,
    targetMatterId,
    query,
    terms,
    items: hits,
    truncated,
    scanned,
    reviewBanner:
      "Keyword search over internal artefacts only. Masked excerpts require lawyer review before reuse in another client matter.",
  }
}

export function parseArtifactRef(
  data: Data
): { artifactType: ArtifactType; artifactId: string; targetMatterId: string } {
  const targetMatterId = parseTargetMatter(data.targetMatterId ?? data.matterId)
  const artifactType = data.artifactType
  if (typeof artifactType !== "string" || !(ARTIFACT_TYPES as readonly string[]).includes(artifactType)) throw badQuery()
  const artifactId = data.artifactId
  if (typeof artifactId !== "string" || !isSafeDocId(artifactId)) throw badQuery()
  return { artifactType: artifactType as ArtifactType, artifactId, targetMatterId }
}