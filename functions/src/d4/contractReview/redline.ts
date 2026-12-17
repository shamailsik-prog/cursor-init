/**
 * Suggested redlines from partner-approved firm templates only.
 * Synthetic seed bodies are never offered as replacement text.
 */

import type { Classification } from "@/platform/p1/types"
import { getClauseType, type ClauseTypeId } from "../contractMaker/clauseLibrary"
import { latestFirmClauseTemplate } from "../templatesEngine/ops"
import { unifiedDiff } from "./diff"
import type { MappedClause, RiskFlag, SuggestedRedline } from "./types"

const REDLINE_KINDS = new Set([
  "one_sided_indemnity",
  "uncapped_liability",
  "unusual_termination",
  "governing_law_forum_mismatch",
  "missing_stamp_duty_or_execution",
  "auto_renewal",
  "non_compete_scope",
  "missing_standard_clause",
])

function fallbackType(flag: RiskFlag): ClauseTypeId | null {
  if (flag.clauseTypeId) return flag.clauseTypeId
  return null
}

export async function suggestRedlines(
  firmId: string,
  accessCeiling: Classification,
  clauses: readonly MappedClause[],
  flags: readonly RiskFlag[]
): Promise<SuggestedRedline[]> {
  const out: SuggestedRedline[] = []
  for (const flag of flags) {
    if (!REDLINE_KINDS.has(flag.kind)) continue
    const clauseTypeId = fallbackType(flag)
    if (!clauseTypeId) continue
    const type = getClauseType(clauseTypeId)
    if (!type) continue
    const current = clauses.find((c) => c.index === flag.clauseIndex) ?? clauses.find((c) => c.clauseTypeId === clauseTypeId)
    const currentExcerpt = current?.body || current?.excerpt || ""
    const firm = await latestFirmClauseTemplate(firmId, clauseTypeId, accessCeiling)
    if (!firm) {
      out.push({
        flagId: flag.id,
        clauseTypeId,
        available: false,
        reason: "no_firm_template",
        templateId: null,
        templateVersion: null,
        currentExcerpt: currentExcerpt.slice(0, 800),
        suggestedBody: null,
        diff: [],
      })
      continue
    }
    const suggestedBody = firm.body
    out.push({
      flagId: flag.id,
      clauseTypeId,
      available: true,
      reason: "firm_template",
      templateId: firm.templateId,
      templateVersion: firm.version,
      currentExcerpt: currentExcerpt.slice(0, 800),
      suggestedBody,
      diff: unifiedDiff(currentExcerpt || `(missing ${type.name} clause)`, suggestedBody),
    })
  }
  return out
}
