/**
 * Unreported citation provenance. Never invents a law-report citation.
 * Missing fields stay off the page. Every export carries [REQUIRES VERIFICATION].
 */
import { REQUIRES_VERIFICATION, type UnreportedJudgmentView } from "./types"

export function formatUnreportedCitation(view: Pick<
  UnreportedJudgmentView,
  "title" | "parties" | "court" | "decisionDate" | "caseNumber" | "coram"
>): string {
  const parties =
    view.parties.length >= 2
      ? `${view.parties[0]} versus ${view.parties.slice(1).join(" and ")}`
      : view.parties[0] || view.title.trim() || "Untitled"
  const lines = [
    `${parties} (unreported)`,
    view.court,
    view.caseNumber,
    view.decisionDate,
    view.coram ? `Coram: ${view.coram}` : null,
    "source = unreported",
    REQUIRES_VERIFICATION,
  ]
  return lines.filter((line): line is string => typeof line === "string" && line.trim() !== "").join("\n")
}
