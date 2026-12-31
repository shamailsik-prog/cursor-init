import { VERIFY, type PlacedContention, type StrategyPlan } from "./types"

function block(title: string, rows: PlacedContention[]): string[] {
  const lines = [title]
  if (rows.length === 0) {
    lines.push("(none)")
    return lines
  }
  for (const row of rows) {
    lines.push(`${row.rank}. ${row.heading}`)
    lines.push(row.body)
    lines.push(row.explanation)
    lines.push(VERIFY)
    for (const counter of row.counters) {
      lines.push(`Counter: ${counter.heading}`)
      lines.push(counter.body)
      for (const reb of counter.rebuttals) {
        lines.push(`Rebuttal: ${reb.heading}`)
        lines.push(reb.body)
      }
    }
  }
  return lines
}

export function renderStrategyBody(plan: StrategyPlan): string {
  const lines = [
    "Advisory argument deployment plan. Not a filing. Not transmitted to any court.",
    `Matter ${plan.matterId}`,
    `Argument set ${plan.setId}`,
    `Classification ${plan.classification}`,
    plan.lawNote,
    VERIFY,
    "",
    ...block("Opening", plan.opening ? [plan.opening] : []),
    "",
    ...block("Main contentions", plan.main),
    "",
    ...block("Alternative", plan.alternative),
    "",
    ...block("Reserve", plan.reserve),
    "",
    "Exposed flanks",
  ]
  if (plan.flanks.length === 0) lines.push("(none)")
  for (const flank of plan.flanks) {
    lines.push(`${flank.heading}: ${flank.kinds.join(", ")}`)
    lines.push(flank.explanation)
    if (flank.lawyerResponse) lines.push(`Lawyer response: ${flank.lawyerResponse}`)
    lines.push(VERIFY)
  }
  return lines.join("\n")
}
