/**
 * Contract Review Memorandum body. Court-ready A4 / TNR formatting is applied
 * by the existing Module 25 exportBinary writers.
 */

import { getClauseType, getContractType } from "../contractMaker/clauseLibrary"
import { renderDiff } from "./diff"
import { REVIEW_METHOD_BANNER, REVIEW_VERIFICATION_LABEL, type MappedClause, type ReviewSource, type RiskFlag, type SuggestedRedline } from "./types"

export function buildMemorandum(input: {
  title: string
  matterId: string
  contractTypeId: string | null
  classification: string
  source: ReviewSource
  analysisSource: "rule_fallback" | "provider"
  clauses: readonly MappedClause[]
  flags: readonly RiskFlag[]
  redlines: readonly SuggestedRedline[]
}): string {
  const typeName = input.contractTypeId ? (getContractType(input.contractTypeId)?.name ?? input.contractTypeId) : "Not stated"
  const sourceLine =
    input.source.kind === "vault"
      ? `Vault document ${input.source.documentId ?? ""}`
      : input.source.kind === "contract"
        ? `Firm contract ${input.source.contractId ?? ""}`
        : input.source.kind === "upload"
          ? `Uploaded file ${input.source.filename ?? input.source.mimeType ?? ""}`
          : "Pasted text"

  const sections: string[] = []
  sections.push("CONTRACT REVIEW MEMORANDUM")
  sections.push("")
  sections.push(`Title: ${input.title}`)
  sections.push(`Matter: ${input.matterId}`)
  sections.push(`Instrument type (catalogue): ${typeName}`)
  sections.push(`Classification: ${input.classification}`)
  sections.push(`Source: ${sourceLine} (${input.source.extraction})`)
  sections.push(`Analysis path: ${input.analysisSource === "provider" ? "provider hints merged into the rule map" : "deterministic rule-based fallback"}`)
  sections.push(`Document type id: contract_review_memo`)
  sections.push("")
  sections.push("1. Scope and method")
  sections.push(REVIEW_METHOD_BANNER)
  sections.push("")
  sections.push("2. Clause map")
  if (input.clauses.length === 0) {
    sections.push("No clauses were segmented from the source text.")
  } else {
    for (const clause of input.clauses) {
      const mapped = clause.clauseTypeId ? (getClauseType(clause.clauseTypeId)?.name ?? clause.clauseTypeId) : "unmapped"
      sections.push(`${clause.index + 1}. ${clause.heading}`)
      sections.push(`   Mapped type: ${mapped} (${clause.mappingSource})`)
      sections.push(`   Excerpt: ${clause.excerpt}`)
    }
  }
  sections.push("")
  sections.push("3. Risk flags")
  if (input.flags.length === 0) {
    sections.push("No rule-based flags were raised. That is not a clean bill of health.")
  } else {
    for (const [i, flag] of input.flags.entries()) {
      sections.push(`${i + 1}. [${flag.severity}] ${flag.kind}`)
      sections.push(`   Excerpt: ${flag.excerpt}`)
      sections.push(`   Rationale: ${flag.rationale}`)
      sections.push(`   Law: ${flag.lawPoint.text}`)
      if (flag.lawPoint.requiresVerification && !flag.lawPoint.text.includes(REVIEW_VERIFICATION_LABEL)) {
        sections.push(`   ${REVIEW_VERIFICATION_LABEL}`)
      }
      if (flag.lawPoint.citation) {
        sections.push(`   Corpus: ${flag.lawPoint.citation.locator}`)
      }
    }
  }
  sections.push("")
  sections.push("4. Suggested redlines (firm templates only)")
  sections.push("Replacement text is taken only from a partner-approved firm clause template. Seed / synthetic library text is not offered as a redline.")
  const offered = input.redlines.filter((row) => row.available)
  const missing = input.redlines.filter((row) => !row.available)
  if (offered.length === 0 && missing.length === 0) {
    sections.push("No redline was requested for the flags on this review.")
  }
  for (const row of offered) {
    const name = getClauseType(row.clauseTypeId)?.name ?? row.clauseTypeId
    sections.push(`Flag ${row.flagId} → ${name} (template ${row.templateId} v${row.templateVersion})`)
    sections.push(renderDiff(row.diff))
    sections.push("")
  }
  for (const row of missing) {
    const name = getClauseType(row.clauseTypeId)?.name ?? row.clauseTypeId
    sections.push(`Flag ${row.flagId} → ${name}: no partner-approved firm template is on file for this clause type, so no replacement text is suggested.`)
  }
  sections.push("")
  sections.push("5. Closing")
  sections.push("This memorandum does not execute, stamp, or file the instrument. Facts must come from the matter record. Counsel must verify every legal proposition before it is relied on.")
  sections.push(REVIEW_VERIFICATION_LABEL)
  return sections.join("\n")
}
