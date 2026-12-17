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

export function originalCitationSpans(body: string, raw: string): string[] {
  const out: string[] = []
  if (raw !== "" && !raw.startsWith(UNRECOGNISED_PREFIX)) {
    for (const hit of body.matchAll(new RegExp(escapeRe(raw), "g"))) out.push(hit[0])
  }
  const stripped = raw.startsWith(UNRECOGNISED_PREFIX) ? raw.slice(UNRECOGNISED_PREFIX.length).trim() : raw.trim()
  if (stripped !== "" && stripped !== raw) {
    for (const hit of body.matchAll(new RegExp(escapeRe(stripped), "g"))) out.push(hit[0])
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
  for (const hit of body.matchAll(new RegExp(flex, "giu"))) out.push(hit[0])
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

function markAll(text: string, span: string): string {
  if (span === "") return text
  const tagged = `${span} ${REQUIRES_VERIFICATION}`
  let out = ""
  let i = 0
  while (i < text.length) {
    const at = text.indexOf(span, i)
    if (at < 0) {
      out += text.slice(i)
      break
    }
    const after = text.slice(at + span.length)
    if (after.startsWith(` ${REQUIRES_VERIFICATION}`) || after.startsWith(REQUIRES_VERIFICATION)) {
      out += text.slice(i, at + span.length)
      i = at + span.length
      continue
    }
    out += text.slice(i, at) + tagged
    i = at + span.length
  }
  return out
}

const US_RE =
  /\b(?:u\s*\/\s*s\.?|under\s+sections?|sections?|sec\.|s\.)\s*([0-9]+[A-Za-z]*)(?:\s*(?:of\s+(?:the\s+)?)?(PPC|CrPC|CPC|P\.?\s*P\.?\s*C\.?|Cr\.?\s*P\.?\s*C\.?|C\.?\s*P\.?\s*C\.?))?/giu
const ARTICLE_RE = /\bArticles?\s+([0-9]+[A-Za-z]*)\b/giu
const ORDER_RE =
  /\bOrder\s+([IVXLCDM]+|\d+)\s+Rules?\s+([0-9]+(?:\s+and\s+[0-9]+)*)(?:\s+(CPC|C\.?\s*P\.?\s*C\.?))?/giu

function collectStatuteMentions(body: string): Array<{ span: string; mention: StatuteKey }> {
  const hits: Array<{ span: string; mention: StatuteKey; start: number }> = []
  for (const m of body.matchAll(US_RE)) {
    const span = m[0]
    const section = String(m[1] ?? "").toLowerCase()
    const instrument = canonicalInstrument(m[2] ?? null)
    hits.push({
      span,
      start: m.index ?? 0,
      mention: { section, instrument, order: null, rules: [] },
    })
  }
  for (const m of body.matchAll(ARTICLE_RE)) {
    hits.push({
      span: m[0],
      start: m.index ?? 0,
      mention: { section: String(m[1] ?? "").toLowerCase(), instrument: "constitution", order: null, rules: [] },
    })
  }
  for (const m of body.matchAll(ORDER_RE)) {
    const rules = String(m[2] ?? "")
      .split(/\s+and\s+/iu)
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n !== "")
    hits.push({
      span: m[0],
      start: m.index ?? 0,
      mention: {
        section: "",
        instrument: canonicalInstrument(m[3] ?? "cpc"),
        order: orderNumber(String(m[1] ?? "")).toLowerCase(),
        rules,
      },
    })
  }
  hits.sort((a, b) => a.start - b.start || b.span.length - a.span.length)
  const kept: Array<{ span: string; mention: StatuteKey }> = []
  let cursor = -1
  for (const hit of hits) {
    if (hit.start < cursor) continue
    kept.push({ span: hit.span, mention: hit.mention })
    cursor = hit.start + hit.span.length
  }
  return kept
}

export function markUngrounded(body: string, sources: GenerationSources): { body: string; marked: string[] } {
  let out = body
  const marked: string[] = []
  const allowed = pinKeys(sources)
  for (const raw of extractCitations(body)) {
    const stripped = raw.startsWith(UNRECOGNISED_PREFIX) ? raw.slice(UNRECOGNISED_PREFIX.length).trim() : raw
    const canonical = normaliseCitation(stripped)
    const key = (canonical ?? stripped).trim().toLowerCase()
    if (allowed.has(key) || (canonical !== null && allowed.has(canonical.toLowerCase()))) continue
    marked.push(raw)
    for (const span of originalCitationSpans(out, raw)) {
      out = markAll(out, span)
    }
  }
  for (const pin of sources.citationPins) {
    if (pin.verified === true) continue
    const span = pin.citation.trim()
    if (span === "" || !out.includes(span)) continue
    marked.push(span)
    out = markAll(out, span)
  }
  const pins = statuteKeys(sources)
  for (const { span, mention } of collectStatuteMentions(out)) {
    if (pins.some((pin) => pinCovers(pin, mention))) continue
    marked.push(span)
    out = markAll(out, span)
  }
  return { body: out, marked }
}

export function pinInstrumentOf(pin: StatutePinSource): string | null {
  return canonicalInstrument(pin.instrument)
}

export async function gateGenerated(title: string, body: string): Promise<GateStatus> {
  const result = await runGate({ title, body, temporalChecks: [] }, activeAuthorityStore())
  return result.status
}
