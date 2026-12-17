/**
 * Module 21 citation viewer shapes and the clearance filter (spec L19.7, L19.11).
 * A row the caller cannot see is omitted. An unknown label is hidden. A published
 * reader that omits the label is stamped public, because that reader has no
 * classification column; a present unknown label is not.
 * Search text matches the public corpus bounds: 2–200 characters, no control
 * characters, not only LIKE metacharacters. The query never carries a matter id.
 */
import { clearanceCovers, isClassification, type Classification } from "@/platform/p1/types"

export const CITATION_REPORTERS = ["PLD", "SCMR", "CLC", "YLR"] as const
export type CitationReporter = (typeof CITATION_REPORTERS)[number]

export const CITATION_TREATMENTS = ["OK", "OVERRULED", "PENDING", "UNVERIFIED"] as const
export type CitationTreatment = (typeof CITATION_TREATMENTS)[number]

export type CitationSource = "public_corpus" | "research_reader"

/** How the published text should be read. `none` is a trusted row at or above the promotion floor. */
export type TextCaution = "none" | "low_confidence" | "review"
export type SourceTrust = "trusted" | "review" | "unknown"

export type CitationHit = {
  id: string
  citation: string
  caseTitle: string | null
  court: string | null
  year: number | null
  reporter: string | null
  benchType: string | null
  isLandmark: boolean | null
  isOverruled: boolean | null
  classification: Classification
}

export type StatuteLink = { label: string }

export type CitationDetail = CitationHit & {
  decisionDate: string | null
  headnotes: string | null
  fullText: string | null
  summary: string | null
  petitioner: string | null
  respondent: string | null
  judgeNames: string[]
  casesCited: string[]
  citing: CitationHit[]
  statutes: StatuteLink[]
  aliases: string[]
  treatment: CitationTreatment
  overruledBy: string | null
  source: CitationSource
  textAvailable: boolean
  citingAvailable: boolean
  statutesAvailable: boolean
  /** False when the links request came back 404. Empty lists are then an error, not "none". */
  linksAvailable: boolean
  citingTruncated: boolean
  /** Present on every text and treatment. A missing assurance fails closed to low_confidence. */
  textCaution: TextCaution
  confidence: number | null
  sourceTrust: SourceTrust | null
}

export type CitationPage = {
  source: CitationSource
  items: CitationHit[]
  nextCursor: string | null
}

export type LandmarkPage = CitationPage & { landmarkFlag: "available" | "not_on_research_view" }

const CONTROL = /[\u0000-\u001F\u007F]/
const ONLY_WILDCARDS = /^[%_\\]+$/
const REPORTER_SET: ReadonlySet<string> = new Set(CITATION_REPORTERS)

export function isCitationReporter(value: unknown): value is CitationReporter {
  return typeof value === "string" && REPORTER_SET.has(value)
}

/**
 * A search literal the public corpus and the research reader can both bind.
 * Returns null when the value is not a string inside the bounds.
 */
export function parseSearchText(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const q = raw.trim()
  if (q.length < 2 || q.length > 200) return null
  if (CONTROL.test(q)) return null
  if (ONLY_WILDCARDS.test(q)) return null
  return q
}

/** Absent or empty is no filter. Any other value that is not a reporter token is refused. */
export function parseReporter(raw: unknown): { ok: true; reporter: CitationReporter | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, reporter: null }
  if (isCitationReporter(raw)) return { ok: true, reporter: raw }
  return { ok: false }
}

/** PLD is a leading token. SCMR, CLC and YLR sit between spaces in the canonical form. */
export function citationMatchesReporter(citation: string, reporter: CitationReporter): boolean {
  if (reporter === "PLD") return citation.startsWith("PLD ")
  return citation.includes(` ${reporter} `)
}

/**
 * The label a reader row carries. `whenOmitted` is `public` for the published
 * corpus (no classification column) and `hide` when a label was required.
 * A present value that is not a known label is hidden.
 */
export function citationLabel(value: unknown, whenOmitted: "public" | "hide"): Classification | null {
  if (value === undefined || value === null) return whenOmitted === "public" ? "public" : null
  return isClassification(value) ? value : null
}

export function visibleTo(clearance: unknown, label: Classification | null): boolean {
  return label !== null && clearanceCovers(clearance, label)
}

export function projectHits<T extends { classification: Classification }>(clearance: unknown, rows: readonly T[]): T[] {
  return rows.filter((row) => visibleTo(clearance, row.classification))
}

/** LIKE metacharacters in a literal, so the bound pattern cannot widen the match. */
export function likeContains(literal: string): string {
  return `%${literal.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

const PLD_PARTS = /^PLD (\d{4}) ([A-Za-z]+)\b/
const OTHER_PARTS = /^(\d{4}) (SCMR|CLC|YLR)\b/

/** Court and year tokens that are already in the citation string. Missing tokens stay null. */
export function partsFromCitation(citation: string): { year: number | null; reporter: string | null; court: string | null } {
  const pld = PLD_PARTS.exec(citation)
  if (pld) return { year: Number(pld[1]), reporter: "PLD", court: pld[2] ?? null }
  const other = OTHER_PARTS.exec(citation)
  if (other) return { year: Number(other[1]), reporter: other[2] ?? null, court: null }
  return { year: null, reporter: null, court: null }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}

function asStringList(value: unknown, cap: number): { items: string[]; truncated: boolean } {
  if (!Array.isArray(value)) return { items: [], truncated: false }
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry !== "string") continue
    const label = entry.trim()
    if (label === "" || label.length > 500) continue
    items.push(label)
    if (items.length >= cap) return { items, truncated: value.length > cap }
  }
  return { items, truncated: false }
}

function hitFromSummary(row: Record<string, unknown>, classification: Classification): CitationHit | null {
  const id = asString(row.id)
  const citation = asString(row.citation)
  if (id === null || citation === null) return null
  const year = typeof row.year === "number" && Number.isInteger(row.year) ? row.year : null
  return {
    id,
    citation,
    caseTitle: asString(row.case_title) ?? asString(row.caseTitle),
    court: asString(row.court),
    year,
    reporter: asString(row.reporter),
    benchType: asString(row.bench_type) ?? asString(row.benchType),
    isLandmark: typeof row.is_landmark === "boolean" ? row.is_landmark : typeof row.isLandmark === "boolean" ? row.isLandmark : null,
    isOverruled: typeof row.is_overruled === "boolean" ? row.is_overruled : typeof row.isOverruled === "boolean" ? row.isOverruled : null,
    classification,
  }
}

/** One published-corpus summary. An unknown classification key hides the row. */
export function mapPublicSummary(row: unknown): CitationHit | null {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return null
  const record = row as Record<string, unknown>
  const label = citationLabel("classification" in record ? record.classification : undefined, "public")
  if (label === null) return null
  return hitFromSummary(record, label)
}

export function mapPublicPage(body: unknown): { items: CitationHit[]; nextCursor: string | null } | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  if (!Array.isArray(record.items)) return null
  const next = record.next_cursor
  if (next !== null && next !== undefined && typeof next !== "string") return null
  const items: CitationHit[] = []
  for (const row of record.items) {
    const hit = mapPublicSummary(row)
    if (hit) items.push(hit)
  }
  return { items, nextCursor: typeof next === "string" && next !== "" ? next : null }
}

/**
 * OK only when a stored verdict says VERIFIED. `is_overruled: false` is the column
 * default and is not an assessment. A recorded overruling is OVERRULED.
 */
export function recordedTreatment(input: {
  verdict?: string | null
  pending?: boolean
  isOverruled: boolean | null
  overruledBy: string | null
}): CitationTreatment {
  if (input.verdict === "OVERRULED" || input.isOverruled === true || (input.overruledBy !== null && input.overruledBy !== "")) {
    return "OVERRULED"
  }
  if (input.pending) return "PENDING"
  if (input.verdict === "VERIFIED") return "OK"
  return "UNVERIFIED"
}

function treatmentOf(isOverruled: boolean | null, overruledBy: string | null): CitationTreatment {
  return recordedTreatment({ isOverruled, overruledBy })
}

const PROMOTION_FLOOR = 0.5

export function cautionLabel(caution: TextCaution): string | null {
  if (caution === "low_confidence") return "Low-confidence OCR, verify against source"
  if (caution === "review") return "Review-trust source, verify against source"
  return null
}

/** A low-confidence or review row is never presented as Treatment OK. */
export function presentTreatment(treatment: CitationTreatment, caution: TextCaution): CitationTreatment {
  if (caution !== "none" && treatment === "OK") return "UNVERIFIED"
  return treatment
}

export function presentCitation<T extends { treatment: CitationTreatment; textCaution: TextCaution }>(detail: T): T {
  return { ...detail, treatment: presentTreatment(detail.treatment, detail.textCaution) }
}

function readAssurance(raw: unknown): { textCaution: TextCaution; confidence: number | null; sourceTrust: SourceTrust | null } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { textCaution: "low_confidence", confidence: null, sourceTrust: null }
  }
  const row = raw as Record<string, unknown>
  const confidence =
    typeof row.confidence_score === "number" && Number.isFinite(row.confidence_score) ? row.confidence_score : null
  const trust = row.source_trust
  const sourceTrust: SourceTrust | null = trust === "trusted" || trust === "review" || trust === "unknown" ? trust : null
  const flag = row.text_caution
  let textCaution: TextCaution = flag === "none" || flag === "low_confidence" || flag === "review" ? flag : "low_confidence"
  if (confidence !== null && confidence < PROMOTION_FLOOR) textCaution = "low_confidence"
  else if (sourceTrust === "review" && textCaution === "none") textCaution = "review"
  else if (sourceTrust !== "trusted" && textCaution === "none") textCaution = "low_confidence"
  return { textCaution, confidence, sourceTrust }
}

/**
 * A published case plus its link payload. Returns null when the case itself
 * cannot be shown. Link lists that are not arrays become empty.
 */
export function mapPublicDetail(detail: unknown, links: unknown, assurance?: unknown): CitationDetail | null {
  const hit = mapPublicSummary(detail)
  if (hit === null || detail === null || typeof detail !== "object" || Array.isArray(detail)) return null
  const row = detail as Record<string, unknown>
  const linkRecord = links !== null && typeof links === "object" && !Array.isArray(links) ? (links as Record<string, unknown>) : null
  const linksAvailable = linkRecord !== null && linkRecord.unavailable !== true
  const cases = asStringList(linkRecord?.cases_cited, 100)
  const citedAlso = asStringList(linkRecord?.citations_cited, 100)
  const statutes = asStringList(linkRecord?.statutes_cited, 100)
  const citing: CitationHit[] = []
  if (linkRecord && Array.isArray(linkRecord.citing)) {
    for (const item of linkRecord.citing) {
      const mapped = mapPublicSummary(item)
      if (mapped && mapped.id !== hit.id) citing.push(mapped)
    }
  }
  const overruledBy = asString(row.overruled_by)
  const names = asStringList(row.judge_names, 40).items
  const decision = asString(row.decision_date)
  const reading = readAssurance(assurance)
  return {
    ...hit,
    isOverruled: hit.isOverruled === null && overruledBy !== null ? true : hit.isOverruled,
    decisionDate: decision,
    headnotes: asString(row.headnotes),
    fullText: asString(row.full_text),
    summary: asString(row.summary),
    petitioner: asString(row.petitioner),
    respondent: asString(row.respondent),
    judgeNames: names,
    casesCited: [...cases.items, ...citedAlso.items.filter((item) => !cases.items.includes(item))],
    citing,
    statutes: statutes.items.map((label) => ({ label })),
    aliases: [],
    treatment: presentTreatment(treatmentOf(hit.isOverruled, overruledBy), reading.textCaution),
    overruledBy,
    source: "public_corpus",
    textAvailable: true,
    citingAvailable: linksAvailable,
    statutesAvailable: linksAvailable,
    linksAvailable,
    citingTruncated: linksAvailable && linkRecord?.citing_truncated === true,
    textCaution: reading.textCaution,
    confidence: reading.confidence,
    sourceTrust: reading.sourceTrust,
  }
}
