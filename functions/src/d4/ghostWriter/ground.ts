/**
 * Ground a generated draft: every extracted case citation must match a pin
 * with a locator; every section-like reference must match a statute pin.
 * Anything else is marked [REQUIRES VERIFICATION]. Then the D4 citation gate
 * is run on the marked text.
 */

import { extractCitations, normaliseCitation, UNRECOGNISED_PREFIX } from "@/services/d4-2/citations"
import { activeAuthorityStore } from "../authority"
import { runGate } from "../gate"
import type { GateStatus } from "../types"
import { REQUIRES_VERIFICATION, type GenerationSources } from "./types"

const SECTION_RE = /\b(?:section|s\.|sec\.)\s*([0-9]+[A-Za-z]*)\b/gi
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Recover the original draft span for a canonical or UNRECOGNISED citation. */
export function originalCitationSpan(body: string, raw: string): string | null {
  if (raw !== "" && !raw.startsWith(UNRECOGNISED_PREFIX) && body.includes(raw)) return raw
  const stripped = raw.startsWith(UNRECOGNISED_PREFIX) ? raw.slice(UNRECOGNISED_PREFIX.length).trim() : raw.trim()
  if (stripped !== "" && body.includes(stripped)) return stripped
  const canonical = normaliseCitation(stripped)
  const key = canonical ?? stripped
  if (key === "") return null
  if (body.includes(key)) return key
  const flex = key
    .split(/\s+/u)
    .map((token) => {
      if (/^[0-9]+$/u.test(token)) return token
      return [...token].map((ch) => `${escapeRe(ch)}[.\\s]{0,2}`).join("") + "\\.?"
    })
    .join("\\s+")
  const hit = new RegExp(flex, "iu").exec(body)
  return hit ? hit[0] : null
}

function pinKeys(sources: GenerationSources): Set<string> {
  const keys = new Set<string>()
  for (const pin of sources.citationPins) {
    const canonical = normaliseCitation(pin.citation)
    if (canonical) keys.add(canonical.toLowerCase())
    keys.add(pin.citation.trim().toLowerCase())
  }
  return keys
}

function sectionKeys(sources: GenerationSources): Set<string> {
  const keys = new Set<string>()
  for (const pin of sources.statutePins) {
    keys.add(pin.sectionNumber.trim().toLowerCase())
  }
  return keys
}

function markOnce(text: string, span: string): string {
  const tagged = `${span} ${REQUIRES_VERIFICATION}`
  if (text.includes(tagged)) return text
  return text.replace(span, tagged)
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
    const span = originalCitationSpan(out, raw)
    if (span) out = markOnce(out, span)
  }
  const sections = sectionKeys(sources)
  out = out.replace(SECTION_RE, (full, num: string) => {
    if (sections.has(String(num).toLowerCase())) return full
    marked.push(full)
    if (full.includes(REQUIRES_VERIFICATION)) return full
    return `${full} ${REQUIRES_VERIFICATION}`
  })
  return { body: out, marked }
}

export async function gateGenerated(title: string, body: string): Promise<GateStatus> {
  const result = await runGate({ title, body, temporalChecks: [] }, activeAuthorityStore())
  return result.status
}
