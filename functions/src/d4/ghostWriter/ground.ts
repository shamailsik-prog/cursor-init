/**
 * Ground a generated draft: every extracted case citation must match a pin
 * with a locator; every section-like reference must match a statute pin.
 * Anything else is marked [REQUIRES VERIFICATION]. Then the D4 citation gate
 * is run on the marked text.
 */

import { extractCitations, normaliseCitation } from "@/services/d4-2/citations"
import { activeAuthorityStore } from "../authority"
import { runGate } from "../gate"
import type { GateStatus } from "../types"
import { REQUIRES_VERIFICATION, type GenerationSources } from "./types"

const SECTION_RE = /\b(?:section|s\.|sec\.)\s*([0-9]+[A-Za-z]*)\b/gi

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
    const canonical = normaliseCitation(raw.replace(/^UNRECOGNISED:\s*/u, ""))
    const key = (canonical ?? raw).trim().toLowerCase()
    if (allowed.has(key) || (canonical !== null && allowed.has(canonical.toLowerCase()))) continue
    marked.push(raw)
    out = markOnce(out, raw)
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
