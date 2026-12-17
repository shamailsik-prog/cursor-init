/**
 * Deterministic risk flags. Every law point is labelled [REQUIRES VERIFICATION]
 * unless a corpus citation is supplied (none are invented here).
 */

import { getClauseType, getContractType, type ClauseTypeId, type ContractTypeId } from "../contractMaker/clauseLibrary"
import { mappedTypeIds } from "./segment"
import { REVIEW_VERIFICATION_LABEL, type LawPoint, type MappedClause, type RiskFlag, type RiskFlagKind, type RiskSeverity } from "./types"

const UNVERIFIED: LawPoint = {
  text: `Whether the flagged wording is unenforceable, unusual or non-compliant under Pakistani law is a question for counsel on the facts. ${REVIEW_VERIFICATION_LABEL}`,
  requiresVerification: true,
  citation: null,
}

const STANDARD_WHEN_TYPE_UNKNOWN: readonly ClauseTypeId[] = [
  "parties",
  "indemnity",
  "limitation_of_liability",
  "termination",
  "governing_law",
  "dispute_resolution_arbitration",
  "stamp_duty",
  "counterparts",
]

const MATERIAL_MISSING = new Set<ClauseTypeId>([
  "indemnity",
  "limitation_of_liability",
  "termination",
  "governing_law",
  "dispute_resolution_arbitration",
  "stamp_duty",
])

function law(text: string): LawPoint {
  const labelled = text.includes(REVIEW_VERIFICATION_LABEL) ? text : `${text} ${REVIEW_VERIFICATION_LABEL}`
  return { text: labelled, requiresVerification: true, citation: null }
}

function hay(clause: MappedClause): string {
  return `${clause.heading}\n${clause.body}`.toLowerCase()
}

function first(clauses: readonly MappedClause[], id: ClauseTypeId): MappedClause | undefined {
  return clauses.find((c) => c.clauseTypeId === id)
}

function clauseOfKind(clauses: readonly MappedClause[], kind: RiskFlagKind): MappedClause | undefined {
  if (kind === "one_sided_indemnity") return first(clauses, "indemnity")
  if (kind === "uncapped_liability") return first(clauses, "limitation_of_liability") ?? first(clauses, "indemnity")
  if (kind === "unusual_termination") return first(clauses, "termination")
  if (kind === "governing_law_forum_mismatch") {
    return first(clauses, "governing_law") ?? first(clauses, "dispute_resolution_arbitration")
  }
  if (kind === "auto_renewal") {
    return clauses.find((c) => /auto(?:matic(?:ally)?)? renew/i.test(hay(c))) ?? first(clauses, "term")
  }
  if (kind === "non_compete_scope") return first(clauses, "non_compete")
  if (kind === "missing_stamp_duty_or_execution") {
    return first(clauses, "stamp_duty") ?? first(clauses, "counterparts")
  }
  return undefined
}

function flag(
  kind: RiskFlagKind,
  severity: RiskSeverity,
  clause: MappedClause | undefined,
  clauseTypeId: ClauseTypeId | null,
  excerpt: string,
  rationale: string,
  lawPoint: LawPoint = UNVERIFIED
): RiskFlag {
  return {
    id: `${kind}:${clause?.index ?? clauseTypeId ?? "none"}`,
    kind,
    severity,
    clauseIndex: clause?.index ?? null,
    clauseTypeId,
    excerpt: excerpt.replace(/\s+/g, " ").trim().slice(0, 400),
    rationale,
    lawPoint,
  }
}

function expectedIds(contractTypeId: ContractTypeId | null): ClauseTypeId[] {
  if (contractTypeId) {
    const type = getContractType(contractTypeId)
    if (type) return [...type.defaultClauseTypeIds]
  }
  return [...STANDARD_WHEN_TYPE_UNKNOWN]
}

function oneSidedIndemnity(text: string): boolean {
  const mutual = /each party shall indemnify|mutual(?:ly)? indemnif|indemnif(?:y|ies) the other/i.test(text)
  if (mutual) return false
  const oneWay = /\b(?:consultant|contractor|employee|supplier|service provider|licensee|borrower|guarantor)\b.{0,80}\bindemnif/i.test(text)
  const onlyShall = /\bshall indemnify\b/i.test(text) && !/\bshall also indemnify\b/i.test(text) && (text.match(/\bindemnif/gi) ?? []).length === 1
  return oneWay || (onlyShall && /\bthe (?:company|client|first party|lender)\b/i.test(text))
}

function uncapped(text: string): boolean {
  if (/unlimited(?:\s+liability)?|without(?:\s+any)?\s+limit|no cap|uncapped/i.test(text)) return true
  if (/\bshall not exceed\b|\baggregate liability\b|\bliability cap\b|\bcap of\b/i.test(text)) return false
  return /indemnif|liable|liability/i.test(text)
}

function unusualTermination(text: string): boolean {
  const oneSidedConvenience =
    /(?:company|client|first party).{0,80}(?:may|shall) terminate.{0,80}(?:without cause|for convenience|immediately)/i.test(text) &&
    !/(?:either party|both parties).{0,40}(?:may|shall) terminate/i.test(text)
  const noNotice = /terminate.{0,60}(?:immediately|without notice|no notice)/i.test(text)
  return oneSidedConvenience || noNotice
}

function lawForumMismatch(text: string): boolean {
  const england = /england(?: and wales)?|english law/i.test(text)
  const pakistan = /pakistan/i.test(text)
  const karachi = /karachi|lahore|islamabad|sindh|punjab|islamabad high/i.test(text)
  const singapore = /singapore/i.test(text)
  const dubai = /dubai|difc/i.test(text)
  const courts = /courts? of ([a-z ]+)/i.exec(text)
  const lawOf = /governed by (?:the )?laws? of ([a-z ]+)/i.exec(text)
  if (england && karachi) return true
  if (singapore && karachi) return true
  if (dubai && pakistan) return true
  if (lawOf && courts) {
    const a = lawOf[1]!.trim().toLowerCase()
    const b = courts[1]!.trim().toLowerCase()
    if (a && b && !b.includes(a.split(" ")[0]!) && !a.includes(b.split(" ")[0]!)) return true
  }
  return england && pakistan && /exclusive jurisdiction/i.test(text)
}

function autoRenewal(text: string): boolean {
  return /auto(?:matic(?:ally)?)?[\s-]*renew/i.test(text) || /renew for (?:successive|further|additional)/i.test(text)
}

function broadNonCompete(text: string): boolean {
  const worldwide = /world[- ]?wide|anywhere in the world|any jurisdiction/i.test(text)
  const perpetual = /in perpetuity|perpetual|indefinite(?:ly)?|for life/i.test(text)
  const anyBusiness = /any business|any trade|all businesses/i.test(text)
  const noDuration = !/\b(?:months?|years?|days?)\b/i.test(text)
  return worldwide || perpetual || anyBusiness || noDuration
}

function missingStampOrExecution(clauses: readonly MappedClause[]): boolean {
  const mapped = mappedTypeIds(clauses)
  if (mapped.has("stamp_duty") && mapped.has("counterparts")) return false
  const blob = clauses.map((c) => hay(c)).join("\n")
  const stamp = /\bstamp(?:\s+duty)?\b|\badhesive stamp\b|\bstamp act\b/i.test(blob)
  const execution = /\bexecuted as a deed\b|\bin witness whereof\b|\bsigned,?\s+sealed\b|\bwitness(?:es)?\b|\bcounterparts\b/i.test(blob)
  return !(stamp && execution)
}

export function detectRiskFlags(
  clauses: readonly MappedClause[],
  contractTypeId: ContractTypeId | null
): RiskFlag[] {
  const out: RiskFlag[] = []
  const mapped = mappedTypeIds(clauses)
  const blob = clauses.map((c) => `${c.heading}\n${c.body}`).join("\n\n")

  for (const id of expectedIds(contractTypeId)) {
    if (mapped.has(id)) continue
    const type = getClauseType(id)
    out.push(
      flag(
        "missing_standard_clause",
        MATERIAL_MISSING.has(id) ? "medium" : "low",
        undefined,
        id,
        type?.name ?? id,
        `The ${type?.name ?? id} clause type from the Module 25 catalogue is not mapped in this instrument. Absence of a standard slot is a drafting observation, not a finding that the instrument is void.`,
        law("Whether a particular clause is required for validity or stamping of this instrument under Pakistani law is for counsel. [REQUIRES VERIFICATION]")
      )
    )
  }

  const indemnity = first(clauses, "indemnity")
  if (indemnity && oneSidedIndemnity(hay(indemnity))) {
    out.push(
      flag(
        "one_sided_indemnity",
        "high",
        indemnity,
        "indemnity",
        indemnity.excerpt,
        "The indemnity wording appears to run in one direction only (a named obligor indemnifies the other, without a matching reverse indemnity).",
        law("Whether a one-sided indemnity is enforceable, or should be read down, under the Contract Act 1872 [REQUIRES VERIFICATION] is for counsel on the facts.")
      )
    )
  }

  const liability = first(clauses, "limitation_of_liability")
  const liabilityText = liability ? hay(liability) : blob
  if (!mapped.has("limitation_of_liability") || uncapped(liabilityText)) {
    const clause = clauseOfKind(clauses, "uncapped_liability")
    out.push(
      flag(
        "uncapped_liability",
        "high",
        clause,
        "limitation_of_liability",
        clause?.excerpt ?? "No limitation of liability clause mapped.",
        mapped.has("limitation_of_liability")
          ? "The liability wording uses unlimited / without-limit language, or states no numeric or formula cap."
          : "No limitation-of-liability clause is mapped, so liability may be uncapped on the face of the instrument.",
        law("Caps on liability and exclusions of consequential loss are questions of Pakistani contract law [REQUIRES VERIFICATION] and of any mandatory consumer or employment rule that actually applies [REQUIRES VERIFICATION].")
      )
    )
  }

  const termination = first(clauses, "termination")
  if (termination && unusualTermination(hay(termination))) {
    out.push(
      flag(
        "unusual_termination",
        "medium",
        termination,
        "termination",
        termination.excerpt,
        "Termination appears to be immediate, without notice, or exercisable for convenience by one party only.",
        law("Whether a unilateral or no-notice termination right is effective depends on the instrument and on Pakistani contract law [REQUIRES VERIFICATION].")
      )
    )
  }

  const governing = first(clauses, "governing_law")
  const forum = first(clauses, "dispute_resolution_arbitration")
  const lawParts = [governing, forum].filter((c): c is MappedClause => c !== undefined)
  const lawText = lawParts.length > 0 ? lawParts.map(hay).join("\n") : blob
  const lawClause = governing ?? forum
  if (lawClause && lawForumMismatch(lawText)) {
    out.push(
      flag(
        "governing_law_forum_mismatch",
        "medium",
        lawClause,
        lawClause.clauseTypeId,
        lawClause.excerpt,
        "The chosen governing law and the named forum / seat do not obviously match (for example English law with a Pakistani court, or the reverse).",
        law("Party autonomy as to governing law and forum, and the attitude of Pakistani courts to foreign-law clauses, [REQUIRES VERIFICATION] must be checked against the statute and the forum's own rules. [REQUIRES VERIFICATION]")
      )
    )
  }

  if (missingStampOrExecution(clauses)) {
    const clause = clauseOfKind(clauses, "missing_stamp_duty_or_execution")
    out.push(
      flag(
        "missing_stamp_duty_or_execution",
        "medium",
        clause,
        "stamp_duty",
        clause?.excerpt ?? "No stamp-duty or execution block mapped.",
        "The instrument does not clearly record stamp duty, witnessing, counterparts, or a deed-execution block.",
        law("Stamping and execution formalities (including the Stamp Act 1899 [REQUIRES VERIFICATION] and any provincial instrument) are a question of the document type, value and place of execution. [REQUIRES VERIFICATION]")
      )
    )
  }

  if (autoRenewal(blob)) {
    const clause = clauseOfKind(clauses, "auto_renewal")
    out.push(
      flag(
        "auto_renewal",
        "medium",
        clause,
        clause?.clauseTypeId ?? "term",
        clause?.excerpt ?? "Automatic renewal language.",
        "The instrument provides for automatic or successive renewal.",
        law("Whether an auto-renewal binds, and what notice is required to stop it, is a question of the clause and of Pakistani contract law [REQUIRES VERIFICATION].")
      )
    )
  }

  const nonCompete = first(clauses, "non_compete")
  if (nonCompete && broadNonCompete(hay(nonCompete))) {
    out.push(
      flag(
        "non_compete_scope",
        "high",
        nonCompete,
        "non_compete",
        nonCompete.excerpt,
        "The non-compete is worldwide, perpetual, indefinite, or not limited by duration, territory or a defined business.",
        law("Restraints of trade (including any Contract Act 1872 provisions on agreements in restraint of trade [REQUIRES VERIFICATION]) are assessed for reasonableness of duration, geography and scope. [REQUIRES VERIFICATION]")
      )
    )
  }

  const seen = new Set<string>()
  return out.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}
