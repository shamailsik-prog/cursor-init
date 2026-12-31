import type { Classification } from "@/platform/p1/types"
import { isKnownClassification, rankOf } from "../../p5/classification"

export function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (isKnownClassification(label) && rankOf(label) > rankOf(best)) best = label
  }
  return best
}

/** Never lower a stored label on rebuild, re-run, save or version. */
export function neverLower(prior: Classification | null, next: Classification): Classification {
  if (prior === null) return next
  return rankOf(prior) >= rankOf(next) ? prior : next
}

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"

/**
 * Citation-like user text is tagged at the excerpt boundary. Never insert inside a token.
 * Hits are user-supplied and never presented as verified law.
 */
const CITATION_LIKE =
  /\b(?:pld|plj|scmr|clc|ylr|mld|nlr|ptd|pcrlj|crpc|ppc|cpc|plc|section|article|art\.|s\.)\b|\b\d{4}\s+[A-Za-z.]{2,}|\b\d{2,4}\b/i

export function markUnverifiedExcerpt(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return trimmed
  if (trimmed.includes(REQUIRES_VERIFICATION)) return trimmed
  if (!CITATION_LIKE.test(trimmed)) return trimmed
  return `${trimmed} ${REQUIRES_VERIFICATION}`
}
