/**
 * Ground a generated draft: every extracted case citation must match a
 * verified corpus pin with a locator; every section-like reference must match
 * a statute pin on both the section number and the instrument. Anything else
 * is marked [REQUIRES VERIFICATION] on every occurrence. Then the D4 citation
 * gate is run on the marked text.
 */

import { extractCitations, normaliseCitation, UNRECOGNISED_PREFIX } from "@/services/d4-2/citations"
import { activeAuthorityStore } from "../authority"
import { runGate } from "../gate"
import type { GateStatus } from "../types"
import { REQUIRES_VERIFICATION, type GenerationSources, type StatutePinSource } from "./types"

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const INSTRUMENT_ALIASES: Record<string, string> = {
  ppc: "ppc",
  "p.p.c": "ppc",
  "p p c": "ppc",
  crpc: "crpc",
  "cr.p.c": "crpc",
  "cr p c": "crpc",
  "code of criminal procedure": "crpc",
  cpc: "cpc",
  "c.p.c": "cpc",
  "c p c": "cpc",
  "code of civil procedure": "cpc",
  constitution: "constitution",
  "const": "constitution",
  "art": "constitution",
  "article": "constitution",
}

export function canonicalInstrument(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null
  const key = raw.trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim()
  if (key === "") return null
  const packed = key.replace(/\s+/g, "")
  return INSTRUMENT_ALIASES[key] ?? INSTRUMENT_ALIASES[packed] ?? packed
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }

function romanToInt(raw: string): number | null {
  const s = raw.toUpperCase()
  if (!/^[IVXLCDM]+$/u.test(s)) return null
  let total = 0
  for (let i = 0; i < s.length; i += 1) {
    const cur = ROMAN[s[i]!] ?? 0
    const next = ROMAN[s[i + 1]!] ?? 0
    total += cur < next ? -cur : cur
  }
  return total > 0 ? total : null
}

function orderNumber(raw: string): string {
  const n = romanToInt(raw)
  if (n !== null) return String(n)
  return raw.replace(/^0+/u, "") || "0"
}

/** Recover the original draft span for a canonical or UNRECOGNISED citation. */
export function originalCitationSpan(body: string, raw: string): string | null {
  return originalCitationSpans(body, raw)[0] ?? null
}

function boundedRe(source: string, flags: string): RegExp {
  return new RegExp(`(?<![0-9A-Za-z])(?:${source})(?![0-9A-Za-z])`, flags)
}

export function originalCitationSpans(body: string, raw: string): string[] {
  const out: string[] = []
  if (raw !== "" && !raw.startsWith(UNRECOGNISED_PREFIX)) {
    for (const hit of body.matchAll(boundedRe(escapeRe(raw), "g"))) out.push(hit[0])
  }
  const stripped = raw.startsWith(UNRECOGNISED_PREFIX) ? raw.slice(UNRECOGNISED_PREFIX.length).trim() : raw.trim()
  if (stripped !== "" && stripped !== raw) {
    for (const hit of body.matchAll(boundedRe(escapeRe(stripped), "g"))) out.push(hit[0])
  }
  const canonical = normaliseCitation(stripped)
  const key = canonical ?? stripped
  if (key === "") return uniqueSpans(out)
  const flex = key
    .split(/\s+/u)
    .map((token) => {
      if (/^[0-9]+$/u.test(token)) return token
      return [...token].map((ch) => `${escapeRe(ch)}[.\\s]{0,2}`).join("") + "\\.?"
    })
    .join("\\s+")
  for (const hit of body.matchAll(boundedRe(flex, "giu"))) out.push(hit[0])
  return uniqueSpans(out)
}

function uniqueSpans(spans: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const span of spans) {
    if (seen.has(span)) continue
    seen.add(span)
    out.push(span)
  }
  return out
}

function pinKeys(sources: GenerationSources): Set<string> {
  const keys = new Set<string>()
  for (const pin of sources.citationPins) {
    if (pin.verified !== true) continue
    const canonical = normaliseCitation(pin.citation)
    if (canonical) keys.add(canonical.toLowerCase())
    keys.add(pin.citation.trim().toLowerCase())
  }
  return keys
}

type StatuteKey = { section: string; instrument: string | null; order: string | null; rules: string[] }

function statuteKeys(sources: GenerationSources): StatuteKey[] {
  return sources.statutePins.map((pin) => ({
    section: pin.sectionNumber.trim().toLowerCase(),
    instrument: canonicalInstrument(pin.instrument),
    order: pin.orderNumber ? orderNumber(pin.orderNumber).toLowerCase() : null,
    rules: (pin.ruleNumbers ?? []).map((n) => String(n).toLowerCase()),
  }))
}

function pinCovers(pin: StatuteKey, mention: StatuteKey): boolean {
  if (mention.order !== null) {
    if (pin.order === null || pin.order !== mention.order) return false
    if (mention.rules.length > 0) {
      const have = new Set(pin.rules)
      if (!mention.rules.every((r) => have.has(r))) return false
    }
  } else if (mention.section !== pin.section) return false
  if (mention.instrument === null) return false
  return pin.instrument === mention.instrument
}

type SpanHit = { start: number; end: number; span: string }

/** Boundary-aware matches of `span` in `text`. A prefix of a longer token (`u/s 49` in `u/s 497`) is not a hit. */
function findBounded(text: string, span: string): SpanHit[] {
  if (span === "") return []
  const hits: SpanHit[] = []
  for (const m of text.matchAll(boundedRe(escapeRe(span), "g"))) {
    const start = m.index ?? 0
    const end = start + m[0].length
    const after = text.slice(end)
    if (after.startsWith(` ${REQUIRES_VERIFICATION}`) || after.startsWith(REQUIRES_VERIFICATION)) continue
    hits.push({ start, end, span: m[0] })
  }
  return hits
}

/** Longest-match-first, non-overlapping splice of `[REQUIRES VERIFICATION]` at the original offsets. */
function spliceMarks(text: string, hits: SpanHit[]): { body: string; marked: string[] } {
  const ranked = [...hits].sort((a, b) => b.span.length - a.span.length || a.start - b.start)
  const kept: SpanHit[] = []
  for (const hit of ranked) {
    if (kept.some((k) => hit.start < k.end && hit.end > k.start)) continue
    kept.push(hit)
  }
  kept.sort((a, b) => a.start - b.start)
  let out = ""
  let cursor = 0
  const marked: string[] = []
  for (const hit of kept) {
    if (hit.start < cursor) continue
    out += text.slice(cursor, hit.start) + `${hit.span} ${REQUIRES_VERIFICATION}`
    marked.push(hit.span)
    cursor = hit.end
  }
  out += text.slice(cursor)
  return { body: out, marked }
}

/** Digit section plus optional -A/-F or 489F and (b)/(c) sub-clauses. */
const SECTION_TOKEN = String.raw`[0-9]+(?:-[A-Za-z][A-Za-z0-9]*|[A-Za-z]+)?(?:\([A-Za-z0-9]+\))?`
const SECTION_SEP = String.raw`(?:\s*,\s*and\s+|\s+and\s+|\s*,\s*|\s*/\s*)`
const SECTION_LIST = String.raw`${SECTION_TOKEN}(?:${SECTION_SEP}${SECTION_TOKEN})*`
const SECTION_INTRO = String.raw`(?:u\s*\/\s*s\.?|under\s+sections?|sections?|sec\.|s\.)`
const STATUTE_INSTRUMENT = String.raw`PPC|CrPC|CPC|CNSA|Constitution|P\.?\s*P\.?\s*C\.?|Cr\.?\s*P\.?\s*C\.?|C\.?\s*P\.?\s*C\.?`

const US_RE = new RegExp(
  String.raw`\b(${SECTION_INTRO})\s*(${SECTION_LIST})(?:\s*(?:of\s+(?:the\s+)?)?(${STATUTE_INSTRUMENT}))?`,
  "giu"
)
const ARTICLE_RE = new RegExp(String.raw`\b(Articles?)\s*(${SECTION_LIST})\b`, "giu")
const ORDER_RE =
  /\bOrder\s+([IVXLCDM]+|\d+)\s+Rules?\s+([0-9]+(?:\s+and\s+[0-9]+)*)(?:\s+(CPC|C\.?\s*P\.?\s*C\.?))?/giu
type StatuteHit = SpanHit & { mention: StatuteKey }

function tokensInList(list: string, listStart: number): Array<{ token: string; start: number; end: number }> {
  const out: Array<{ token: string; start: number; end: number }> = []
  for (const m of list.matchAll(new RegExp(SECTION_TOKEN, "giu"))) {
    const token = m[0]
    const start = listStart + (m.index ?? 0)
    out.push({ token, start, end: start + token.length })
  }
  return out
}

function mentionsFromSectionList(
  body: string,
  match: string,
  matchStart: number,
  list: string,
  instrumentRaw: string | null,
  defaultInstrument: string | null
): StatuteHit[] {
  const listStart = matchStart + match.indexOf(list)
  const tokens = tokensInList(list, listStart)
  if (tokens.length === 0) return []
  const matchEnd = matchStart + match.length
  const instrument = canonicalInstrument(instrumentRaw) ?? defaultInstrument
  if (tokens.length === 1) {
    const token = tokens[0]!
    return [
      {
        start: matchStart,
        end: matchEnd,
        span: match,
        mention: { section: token.token.toLowerCase(), instrument, order: null, rules: [] },
      },
    ]
  }
  return tokens.map((token, i) => {
    const isLast = i === tokens.length - 1
    const end = isLast && instrumentRaw !== null ? matchEnd : token.end
    return {
      start: token.start,
      end,
      span: body.slice(token.start, end),
      mention: { section: token.token.toLowerCase(), instrument, order: null, rules: [] },
    }
  })
}

function collectStatuteMentions(body: string): StatuteHit[] {
  const hits: StatuteHit[] = []
  for (const m of body.matchAll(US_RE)) {
    hits.push(
      ...mentionsFromSectionList(body, m[0], m.index ?? 0, String(m[2] ?? ""), m[3] ?? null, null)
    )
  }
  for (const m of body.matchAll(ARTICLE_RE)) {
    hits.push(
      ...mentionsFromSectionList(body, m[0], m.index ?? 0, String(m[2] ?? ""), null, "constitution")
    )
  }
  for (const m of body.matchAll(ORDER_RE)) {
    const rules = String(m[2] ?? "")
      .split(/\s+and\s+/iu)
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n !== "")
    const start = m.index ?? 0
    hits.push({
      start,
      end: start + m[0].length,
      span: m[0],
      mention: {
        section: "",
        instrument: canonicalInstrument(m[3] ?? "cpc"),
        order: orderNumber(String(m[1] ?? "")).toLowerCase(),
        rules,
      },
    })
  }
  hits.sort((a, b) => a.start - b.start || b.span.length - a.span.length)
  const kept: StatuteHit[] = []
  let cursor = -1
  for (const hit of hits) {
    if (hit.start < cursor) continue
    kept.push(hit)
    cursor = hit.end
  }
  return kept
}

export function markUngrounded(body: string, sources: GenerationSources): { body: string; marked: string[] } {
  const hits: SpanHit[] = []
  const allowed = pinKeys(sources)
  for (const raw of extractCitations(body)) {
    const stripped = raw.startsWith(UNRECOGNISED_PREFIX) ? raw.slice(UNRECOGNISED_PREFIX.length).trim() : raw
    const canonical = normaliseCitation(stripped)
    const key = (canonical ?? stripped).trim().toLowerCase()
    if (allowed.has(key) || (canonical !== null && allowed.has(canonical.toLowerCase()))) continue
    for (const span of originalCitationSpans(body, raw)) hits.push(...findBounded(body, span))
  }
  for (const pin of sources.citationPins) {
    if (pin.verified === true) continue
    hits.push(...findBounded(body, pin.citation.trim()))
  }
  const pins = statuteKeys(sources)
  for (const hit of collectStatuteMentions(body)) {
    if (pins.some((pin) => pinCovers(pin, hit.mention))) continue
    hits.push({ start: hit.start, end: hit.end, span: hit.span })
  }
  return spliceMarks(body, hits)
}

export function pinInstrumentOf(pin: StatutePinSource): string | null {
  return canonicalInstrument(pin.instrument)
}

export async function gateGenerated(title: string, body: string): Promise<GateStatus> {
  const result = await runGate({ title, body, temporalChecks: [] }, activeAuthorityStore())
  return result.status
}
