/**
 * Deterministic assembly of a contract from rendered clause slots.
 * No model is called. Clause text is already sourced (firm template or labelled
 * synthetic seed) before this function runs.
 */

import { SYNTHETIC_SAMPLE_BANNER, type ClauseProvenanceKind, type ClauseTypeId, getClauseType } from "./clauseLibrary"

export type AssembledClause = {
  clauseTypeId: ClauseTypeId
  heading: string
  body: string
  provenance: {
    kind: ClauseProvenanceKind
    templateId: string | null
    templateVersion: number | null
  }
}

export type InstrumentForm = "agreement" | "resolution"

export function instrumentFormOf(contractTypeId: string): InstrumentForm {
  return contractTypeId === "board_resolution" || contractTypeId === "shareholder_resolution" ? "resolution" : "agreement"
}

export function assembleContract(
  title: string,
  clauses: readonly AssembledClause[],
  form: InstrumentForm = "agreement"
): string {
  const allFirmTemplates = clauses.length > 0 && clauses.every((c) => c.provenance.kind === "firm_template")
  const parts: string[] = [title, ""]
  if (!allFirmTemplates) {
    parts.push(SYNTHETIC_SAMPLE_BANNER, "")
  }
  clauses.forEach((clause, index) => {
    const n = index + 1
    const type = getClauseType(clause.clauseTypeId)
    const heading = clause.heading || type?.name || clause.clauseTypeId
    const source =
      clause.provenance.kind === "firm_template"
        ? `Source: firm template ${clause.provenance.templateId ?? "unknown"} v${clause.provenance.templateVersion ?? "?"}. [REQUIRES VERIFICATION]`
        : "Source: labelled synthetic seed (style only)."
    parts.push(`${n}. ${heading}`)
    parts.push(source)
    parts.push(clause.body.trim())
    parts.push("")
  })
  if (form === "agreement") {
    parts.push("IN WITNESS WHEREOF the Parties have executed this Agreement on the date first written above.")
    parts.push("")
    parts.push("_____________________________          _____________________________")
    parts.push("For the First Party                    For the Second Party")
  }
  return parts.join("\n").trim() + "\n"
}

/** Append labelled schedules after the clause body. Used by L12.1 and by Module 25 rebuilds. */
export function appendScheduleBlock(
  text: string,
  schedules: readonly { heading: string; body: string }[]
): string {
  if (schedules.length === 0) return text
  const parts = [text.trim(), "", "SCHEDULES", ""]
  schedules.forEach((schedule, index) => {
    parts.push(`Schedule ${index + 1}. ${schedule.heading}`)
    parts.push("Source: labelled synthetic seed (style only).")
    parts.push(schedule.body.trim())
    parts.push("")
  })
  return parts.join("\n").trim() + "\n"
}

const BRIEF_GAP_PREFIX = "[[GAP: "

function filledBriefValue(value: string | undefined): boolean {
  return Boolean(value) && !value!.startsWith(BRIEF_GAP_PREFIX)
}

/**
 * Echo brief facts that Module 25 seeds do not interpolate. Safe on every
 * rebuild path (insertClause, applyTemplate, schedule save): empty or gap
 * values add nothing.
 */
export function appendBriefRecord(text: string, variables: Record<string, string>): string {
  const parts = [text.trim()]
  if (filledBriefValue(variables.keyTerms)) {
    parts.push("", "KEY COMMERCIAL TERMS (from the brief)", "Source: the matter brief. Not a sourced clause.", variables.keyTerms)
  }
  if (filledBriefValue(variables.governingLaw)) {
    parts.push(
      "",
      "GOVERNING LAW RECORDED ON THE BRIEF",
      `${variables.governingLaw}. Whether this displaces the governing-law clause above is for counsel. [REQUIRES VERIFICATION]`
    )
  }
  if (filledBriefValue(variables.disputeForum)) {
    parts.push(
      "",
      "DISPUTE FORUM RECORDED ON THE BRIEF",
      `${variables.disputeForum}. Distinct from any arbitration seat. [REQUIRES VERIFICATION]`
    )
  }
  return parts.join("\n").trim() + "\n"
}
