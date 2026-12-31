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
