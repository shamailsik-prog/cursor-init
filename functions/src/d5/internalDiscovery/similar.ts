import type { CallAudit } from "../../p5/audit"
import type { Session } from "../../p5/auth"
import type { Data } from "../../p5/common"
import {
  accessibleMatterIds,
  parseQueryText,
  parseTargetMatter,
  requireTargetMatter,
} from "./access"
import { scanInternalCatalog } from "./catalog"
import { queryTerms } from "./text"
import { SEARCH_MODE, type SimilarMatter } from "./types"

export async function getSimilarMattersHandler({ caller }: Session, data: Data, audit: CallAudit) {
  audit.firmId = caller.firmId
  const targetMatterId = parseTargetMatter(data.targetMatterId ?? data.matterId)
  const query = parseQueryText(data.q ?? data.query)
  const targetLabel = await requireTargetMatter(caller, targetMatterId)
  audit.classification = targetLabel
  audit.target = `matters/${targetMatterId}`
  const terms = queryTerms(query)
  const sourceMatters = await accessibleMatterIds(caller, targetMatterId)
  const { hits } = await scanInternalCatalog(caller, targetMatterId, terms, null, sourceMatters)
  const byMatter = new Map<string, SimilarMatter>()
  for (const hit of hits) {
    const prev = byMatter.get(hit.sourceMatterId)
    if (!prev) {
      byMatter.set(hit.sourceMatterId, {
        matterId: hit.sourceMatterId,
        score: hit.score,
        matchedTerms: terms.filter((t) => hit.excerpt.toLowerCase().includes(t) || hit.title.toLowerCase().includes(t)),
        artifactCount: 1,
      })
    } else {
      prev.score += hit.score
      prev.artifactCount += 1
      for (const t of terms) {
        if ((hit.excerpt.toLowerCase().includes(t) || hit.title.toLowerCase().includes(t)) && !prev.matchedTerms.includes(t)) {
          prev.matchedTerms.push(t)
        }
      }
    }
  }
  const items = [...byMatter.values()].sort((a, b) => b.score - a.score || a.matterId.localeCompare(b.matterId))
  await audit.allow()
  return { mode: SEARCH_MODE, targetMatterId, query, items }
}