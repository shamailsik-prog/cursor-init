/**
 * Deterministic L11.1 critique. Works without a provider. Every finding names a
 * quoted passage or a missing section. Supported means supported by draft text.
 */
import { getChecklistForType } from "@/platform/d4/checklist"
import { getDocumentType, reviewChecklistOf } from "@/platform/d4/doctypes"
import {
  ADVISORY_BANNER,
  REQUIRES_VERIFICATION,
  SUPPORTED_REASON,
  type ContentionMark,
  type CritiqueContention,
  type CritiqueGap,
  type CritiqueInconsistency,
  type CritiqueRepetition,
  type CritiqueSuggestion,
  type QuotedPassage,
  type ReadinessVerdict,
  type StyleObservation,
} from "./types"

const CITATION_LIKE =
  /\b(?:pld|plj|scmr|clc|ylr|mld|nlr|ptd|pcrlj|crpc|ppc|cpc|plc|section|article|art\.|s\.)\b|\b\d{4}\s+[A-Za-z.]{2,}/i

const CONTENTION_START =
  /^(?:that the\b|ground\s+\d+|it is submitted\b|the petitioner\b|the applicant\b|the plaintiff\b|the appellant\b|\d+[.)]\s+)/i

const DATE_RE = /\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/g
const AMOUNT_RE = /\b(?:rs\.?|pkr|rupees)\s*[\d,]+(?:\.\d+)?\b|\b[\d,]{3,}(?:\.\d+)?\s*(?:rupees|rs\.?)\b/gi

export type EngineResult = {
  gaps: CritiqueGap[]
  contentions: CritiqueContention[]
  suggestions: CritiqueSuggestion[]
  repetitions: CritiqueRepetition[]
  inconsistencies: CritiqueInconsistency[]
  styleObservations: StyleObservation[]
  readiness: { verdict: ReadinessVerdict; reason: string }
  advisory: string
}

export function markUnverified(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return trimmed
  if (trimmed.includes(REQUIRES_VERIFICATION)) return trimmed
  if (!CITATION_LIKE.test(trimmed)) return trimmed
  return `${trimmed} ${REQUIRES_VERIFICATION}`
}

function passageAt(text: string, start: number, end: number): QuotedPassage {
  const from = Math.max(0, start)
  const to = Math.min(text.length, Math.max(from, end))
  return { start: from, end: to, quote: text.slice(from, to) }
}

function significantTokens(label: string): string[] {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length >= 5 && !["shall", "where", "which", "their", "there"].includes(token))
}

function humanizeField(field: string): string {
  return field.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim()
}

function sectionPresent(text: string, label: string): boolean {
  const hay = text.toLowerCase()
  const human = humanizeField(label).toLowerCase()
  if (human && hay.includes(human)) return true
  const tokens = significantTokens(label)
  if (tokens.length === 0) return hay.includes(label.toLowerCase())
  const hits = tokens.filter((token) => hay.includes(token)).length
  return hits >= Math.min(2, tokens.length)
}

function paragraphsOf(text: string): Array<{ start: number; end: number; body: string }> {
  const out: Array<{ start: number; end: number; body: string }> = []
  const re = /\S[\s\S]*?(?=\n\s*\n|$)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const body = match[0].trim()
    if (!body) continue
    const start = match.index + match[0].indexOf(body[0] ?? "")
    out.push({ start, end: start + body.length, body })
  }
  return out
}

function sentencesOf(text: string): Array<{ start: number; end: number; body: string }> {
  const out: Array<{ start: number; end: number; body: string }> = []
  const re = /[^.!?\n]+[.!?]?/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const body = match[0].trim()
    if (body.length < 24) continue
    const start = match.index + match[0].indexOf(body[0] ?? "")
    out.push({ start, end: start + body.length, body })
  }
  return out
}

function markContention(body: string): { mark: ContentionMark; reason: string } {
  const hasDate = DATE_RE.test(body)
  DATE_RE.lastIndex = 0
  const hasAmount = AMOUNT_RE.test(body)
  AMOUNT_RE.lastIndex = 0
  const hasAnnexure = /\bannexure\b/i.test(body)
  const hasRecord = /\b(?:fir|order|notice|agreement|record|as stated|as pleaded)\b/i.test(body)
  if (hasDate || hasAmount || hasAnnexure) {
    return { mark: "supported", reason: SUPPORTED_REASON }
  }
  if (hasRecord) {
    return {
      mark: "weak",
      reason: "The contention refers to the record but quotes no date, amount, or annexure from the draft.",
    }
  }
  return {
    mark: "unsupported",
    reason: "The draft text does not quote a date, amount, annexure, or record reference for this contention.",
  }
}

function collectExpected(documentTypeId: string): string[] {
  const type = getDocumentType(documentTypeId)
  if (!type) return []
  const names = new Set<string>()
  for (const field of type.requiredFields) names.add(humanizeField(field))
  for (const item of reviewChecklistOf(type)) names.add(item)
  const filing = getChecklistForType(documentTypeId)
  if (filing.known) {
    for (const item of filing.items) names.add(item.label)
  }
  return [...names]
}

function findGaps(text: string, documentTypeId: string): CritiqueGap[] {
  const gaps: CritiqueGap[] = []
  for (const section of collectExpected(documentTypeId)) {
    if (sectionPresent(text, section)) continue
    gaps.push({
      gapId: `gap-${gaps.length + 1}`,
      section,
      reason: `The draft does not contain the expected section "${section}".`,
      passage: null,
    })
  }
  return gaps
}

function findContentions(text: string): CritiqueContention[] {
  const out: CritiqueContention[] = []
  for (const para of paragraphsOf(text)) {
    if (!CONTENTION_START.test(para.body) && !/\b(?:because|therefore|submitted that)\b/i.test(para.body)) continue
    const judged = markContention(para.body)
    out.push({
      contentionId: `contention-${out.length + 1}`,
      mark: judged.mark,
      reason: markUnverified(judged.reason),
      passage: passageAt(text, para.start, para.end),
    })
  }
  return out
}

function findRepetitions(text: string): CritiqueRepetition[] {
  const seen = new Map<string, Array<{ start: number; end: number; body: string }>>()
  for (const sentence of sentencesOf(text)) {
    const key = sentence.body.toLowerCase().replace(/\s+/g, " ")
    const list = seen.get(key) ?? []
    list.push(sentence)
    seen.set(key, list)
  }
  const out: CritiqueRepetition[] = []
  for (const rows of seen.values()) {
    if (rows.length < 2) continue
    out.push({
      repetitionId: `repeat-${out.length + 1}`,
      quote: rows[0]!.body,
      count: rows.length,
      passages: rows.map((row) => passageAt(text, row.start, row.end)),
    })
  }
  return out
}

function uniqueMatches(text: string, re: RegExp): Array<{ value: string; start: number; end: number }> {
  const out: Array<{ value: string; start: number; end: number }> = []
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    out.push({ value: match[0], start: match.index, end: match.index + match[0].length })
  }
  return out
}

function findInconsistencies(text: string): CritiqueInconsistency[] {
  const out: CritiqueInconsistency[] = []
  const dates = uniqueMatches(text, DATE_RE)
  const dateValues = [...new Set(dates.map((row) => row.value))]
  if (dateValues.length >= 2 && /\bdated\b/i.test(text)) {
    out.push({
      inconsistencyId: `inconsistency-${out.length + 1}`,
      kind: "date",
      values: dateValues,
      passages: dates.map((row) => passageAt(text, row.start, row.end)),
    })
  }
  const amounts = uniqueMatches(text, AMOUNT_RE)
  const amountValues = [...new Set(amounts.map((row) => row.value.replace(/\s+/g, " ").toLowerCase()))]
  if (amountValues.length >= 2) {
    out.push({
      inconsistencyId: `inconsistency-${out.length + 1}`,
      kind: "amount",
      values: amountValues,
      passages: amounts.map((row) => passageAt(text, row.start, row.end)),
    })
  }
  return out
}

function suggestionsFor(
  gaps: CritiqueGap[],
  contentions: CritiqueContention[],
  inconsistencies: CritiqueInconsistency[]
): CritiqueSuggestion[] {
  const out: CritiqueSuggestion[] = []
  for (const gap of gaps) {
    out.push({
      suggestionId: `suggestion-${out.length + 1}`,
      section: gap.section,
      text: markUnverified(`Add the missing section "${gap.section}" and tie it to the draft's facts.`),
      status: "open",
      passage: null,
      missingSection: gap.section,
    })
  }
  for (const contention of contentions) {
    if (contention.mark === "supported") continue
    out.push({
      suggestionId: `suggestion-${out.length + 1}`,
      section: "Contentions",
      text: markUnverified(
        `Strengthen this contention with a quoted date, amount, annexure, or record passage from the draft: "${contention.passage.quote.slice(0, 180)}"`
      ),
      status: "open",
      passage: contention.passage,
      missingSection: null,
    })
  }
  for (const row of inconsistencies) {
    out.push({
      suggestionId: `suggestion-${out.length + 1}`,
      section: "Consistency",
      text: `Reconcile the inconsistent ${row.kind} values: ${row.values.join(" / ")}.`,
      status: "open",
      passage: row.passages[0] ?? null,
      missingSection: null,
    })
  }
  return out
}

function readinessOf(
  gaps: CritiqueGap[],
  contentions: CritiqueContention[],
  inconsistencies: CritiqueInconsistency[]
): { verdict: ReadinessVerdict; reason: string } {
  const unsupported = contentions.filter((row) => row.mark === "unsupported").length
  const weak = contentions.filter((row) => row.mark === "weak").length
  if (unsupported > 0 || gaps.length >= 3 || inconsistencies.length > 0) {
    return {
      verdict: "not_ready",
      reason: "Advisory: gaps, unsupported contentions, or inconsistent dates or amounts remain.",
    }
  }
  if (gaps.length > 0 || weak > 0) {
    return {
      verdict: "needs_work",
      reason: "Advisory: some expected sections or contention support are still thin.",
    }
  }
  return {
    verdict: "ready_for_partner_review",
    reason: "Advisory: no deterministic gap, unsupported contention, or inconsistency was found. This is not an approval.",
  }
}

export function styleObservationsOf(
  text: string,
  headingOrder: readonly string[] | undefined
): StyleObservation[] {
  if (!headingOrder || headingOrder.length === 0) return []
  const hay = text.toLowerCase()
  const missing = headingOrder.filter((heading) => heading.trim() !== "" && !hay.includes(heading.toLowerCase()))
  if (missing.length === 0) {
    return [{ observationId: "style-1", text: "The draft uses the firm's recorded heading order." }]
  }
  return [
    {
      observationId: "style-1",
      text: `Optional style observation: the firm's recorded headings not found in this draft: ${missing.join(", ")}.`,
    },
  ]
}

export function runDeterministicCritique(text: string, documentTypeId: string, headingOrder?: readonly string[]): EngineResult {
  const gaps = findGaps(text, documentTypeId)
  const contentions = findContentions(text)
  const repetitions = findRepetitions(text)
  const inconsistencies = findInconsistencies(text)
  const suggestions = suggestionsFor(gaps, contentions, inconsistencies)
  return {
    gaps,
    contentions,
    suggestions,
    repetitions,
    inconsistencies,
    styleObservations: styleObservationsOf(text, headingOrder),
    readiness: readinessOf(gaps, contentions, inconsistencies),
    advisory: ADVISORY_BANNER,
  }
}
