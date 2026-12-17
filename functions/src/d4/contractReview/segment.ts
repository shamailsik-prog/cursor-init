/**
 * Deterministic clause segmentation and mapping onto Module 25 clause types.
 * Heading and body keyword matches only. No invented types.
 */

import { CLAUSE_TYPES, getClauseType, type ClauseTypeId } from "../contractMaker/clauseLibrary"
import type { MappedClause } from "./types"

const EXCERPT_CHARS = 280

const NUMBERED_HEADING =
  /^(?:(?:article|clause|section|schedule)\s+[0-9ivxlcdm]+(?:\.[0-9]+)*|[0-9]+(?:\.[0-9]+)*[.)])$/i
/** All-caps titles only. The `/i` flag would treat wrapped sentence case as a heading. */
const ALLCAPS_HEADING = /^[A-Z][A-Z0-9 ,/&'()-]{7,}$/

type KeywordRule = { id: ClauseTypeId; heading: RegExp; body?: RegExp }

const RULES: readonly KeywordRule[] = [
  { id: "parties", heading: /\b(parties|party)\b/, body: /\bthis agreement is made\b|\bbetween:\s/ },
  { id: "recitals", heading: /\b(recital|whereas|background)\b/, body: /\bwhereas\b/ },
  { id: "definitions", heading: /\bdefinitions?\b/ },
  { id: "interpretation", heading: /\binterpretation\b|\bconstruction\b/ },
  { id: "consideration", heading: /\bconsideration\b/ },
  { id: "payment", heading: /\bpayment\b|\bfees?\b|\bprice\b|\bcharges?\b/ },
  { id: "term", heading: /\bterm\b|\bduration\b|\btenure\b/ },
  { id: "commencement", heading: /\bcommencement\b|\beffective date\b/ },
  { id: "termination", heading: /\bterminat|\bexpiry\b|\bexpiration\b/ },
  { id: "confidentiality", heading: /\bconfidential|\bnon-?disclosure\b/ },
  { id: "intellectual_property", heading: /\bintellectual property\b|\bcopyright\b|\btrade ?marks?\b/ },
  { id: "data_protection", heading: /\bdata protection\b|\bpersonal data\b|\bprivacy\b/ },
  { id: "indemnity", heading: /\bindemn/ },
  { id: "limitation_of_liability", heading: /\blimitation of liability\b|\bliability\b|\bexclusion of (?:liability|damages)\b|\bcap on/ },
  { id: "warranties", heading: /\bwarrant|\brepresentations?\b/ },
  { id: "conditions_precedent", heading: /\bconditions? precedent\b/ },
  { id: "force_majeure", heading: /\bforce majeure\b/ },
  { id: "governing_law", heading: /\bgoverning law\b|\bchoice of law\b|\bproper law\b/ },
  { id: "dispute_resolution_arbitration", heading: /\barbitration\b|\bdispute resolution\b|\bjurisdiction\b|\bforum\b/ },
  { id: "notices", heading: /\bnotices?\b/ },
  { id: "assignment", heading: /\bassignment\b|\bnovation\b/ },
  { id: "non_compete", heading: /\bnon-?compete\b|\brestraint of trade\b|\brestrictive covenant\b/ },
  { id: "non_solicitation", heading: /\bnon-?solicit/ },
  { id: "entire_agreement", heading: /\bentire agreement\b|\bwhole agreement\b/ },
  { id: "severability", heading: /\bseverab/ },
  { id: "variation", heading: /\bvariation\b|\bamendment\b/ },
  { id: "waiver", heading: /\bwaiver\b/ },
  { id: "counterparts", heading: /\bcounterparts?\b/ },
  { id: "stamp_duty", heading: /\bstamp duty\b|\bstamp\b|\bexecution\b/ },
  { id: "taxes", heading: /\btaxes\b|\bwithholding\b/ },
  { id: "insurance", heading: /\binsurance\b/ },
  { id: "anti_bribery", heading: /\bbriber|\banti-?corrupt|\banti-?bribery\b/ },
  { id: "further_assurance", heading: /\bfurther assurance/ },
  { id: "costs", heading: /\bcosts\b|\bexpenses\b/ },
  { id: "relationship_of_parties", heading: /\bindependent contractor\b|\brelationship of (?:the )?parties\b/ },
  { id: "third_party_rights", heading: /\bthird part/ },
]

function excerptOf(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= EXCERPT_CHARS) return collapsed
  return `${collapsed.slice(0, EXCERPT_CHARS - 1).trimEnd()}…`
}

function isHeadingLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed.length < 3 || trimmed.length > 160) return false
  if (NUMBERED_HEADING.test(trimmed) || ALLCAPS_HEADING.test(trimmed)) return true
  if (/^[0-9]+(?:\.[0-9]+)*[.)]\s+\S/.test(trimmed) && trimmed.length < 120) return true
  return false
}

function stripNumber(heading: string): string {
  return heading.replace(/^(?:article|clause|section|schedule)\s+[0-9ivxlcdm.]+[:.\s-]*/i, "").replace(/^[0-9]+(?:\.[0-9]+)*[.)]\s*/, "").trim()
}

function mapHeading(heading: string): ClauseTypeId | null {
  const hay = stripNumber(heading).toLowerCase()
  for (const rule of RULES) {
    if (rule.heading.test(hay)) return rule.id
  }
  for (const type of CLAUSE_TYPES) {
    if (type.name.toLowerCase() === hay) return type.id
  }
  return null
}

function mapBody(body: string): ClauseTypeId | null {
  const hay = body.slice(0, 800).toLowerCase()
  for (const rule of RULES) {
    if (rule.body?.test(hay)) return rule.id
  }
  return null
}

export function segmentAndMap(sourceText: string): MappedClause[] {
  const normalised = sourceText.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim()
  if (normalised === "") return []
  const lines = normalised.split("\n")
  const blocks: Array<{ heading: string; body: string }> = []
  let currentHeading = "Preamble"
  let currentBody: string[] = []
  let sawHeading = false

  const flush = (): void => {
    const body = currentBody.join("\n").trim()
    if (currentHeading === "Preamble" && body === "") return
    blocks.push({ heading: currentHeading, body })
  }

  for (const line of lines) {
    if (isHeadingLine(line) && (sawHeading || currentBody.join("").trim() !== "" || /^\s*(?:[0-9]+|[A-Z])/.test(line))) {
      flush()
      sawHeading = true
      currentHeading = line.trim()
      currentBody = []
      continue
    }
    currentBody.push(line)
  }
  flush()

  if (blocks.length === 0) {
    blocks.push({ heading: "Instrument", body: normalised })
  }

  const used = new Set<ClauseTypeId>()
  return blocks.map((block, index) => {
    const fromHeading = mapHeading(block.heading)
    let clauseTypeId: ClauseTypeId | null = fromHeading
    let mappingSource: MappedClause["mappingSource"] = fromHeading ? "heading" : "unmapped"
    if (!clauseTypeId) {
      const fromBody = mapBody(`${block.heading}\n${block.body}`)
      if (fromBody) {
        clauseTypeId = fromBody
        mappingSource = "body"
      }
    }
    if (clauseTypeId && used.has(clauseTypeId) && mappingSource !== "heading") {
      // A second body hit of the same type stays mapped; duplicates are allowed.
    }
    if (clauseTypeId) used.add(clauseTypeId)
    if (clauseTypeId && !getClauseType(clauseTypeId)) {
      clauseTypeId = null
      mappingSource = "unmapped"
    }
    return {
      index,
      heading: block.heading,
      body: block.body,
      excerpt: excerptOf(block.body || block.heading),
      clauseTypeId,
      mappingSource,
    }
  })
}

export function mappedTypeIds(clauses: readonly MappedClause[]): Set<ClauseTypeId> {
  const ids = new Set<ClauseTypeId>()
  for (const clause of clauses) {
    if (clause.clauseTypeId) ids.add(clause.clauseTypeId)
  }
  return ids
}
