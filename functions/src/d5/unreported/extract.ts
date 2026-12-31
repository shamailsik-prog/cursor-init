/**
 * Deterministic candidate extraction from pasted or DOCX judgment text.
 * Never invents a reporter citation. Missing fields stay null / empty.
 * No P1, no OCR, no URL fetch.
 */
import { MAX_FIELD_CHARS, MAX_PARTIES, MAX_PARTY_CHARS, type JudgmentMeta } from "./types"

const VERSUS = /\s+(?:versus|v(?:ersus)?\.?|vs\.?)\s+/i
const COURT =
  /\b((?:the\s+)?(?:supreme court of pakistan|islamabad high court|lahore high court|sindh high court|peshawar high court|balochistan high court|federal shariat court|(?:high|district(?:\s+and\s+sessions)?|sessions)\s+court(?:\s+of\s+[A-Za-z .'-]+)?))/i
const CASE_NUMBER =
  /\b((?:C\.?\s*P\.?|Crl\.?\s*(?:A(?:ppeal)?|M(?:isc)?\.?)?|W\.?\s*P\.?|Civil\s+Appeal|Criminal\s+Appeal|Suit|R\.?\s*A\.?|I\.?\s*C\.?\s*A\.?|Const\.?\s*P(?:etition)?)\.?\s*(?:No\.?\s*)?\d+\s+of\s+\d{4})\b/i
const DATED = /(?:dated|date of (?:hearing|decision|judgment)|decided on)\s*[:.]?\s*([0-9]{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9},?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/i
const CORAM = /(?:coram|before)\s*[:.]\s*([^\n]{3,200})/i
const HONBLE = /\bHon'?ble\b/i

function clip(value: string, max: number): string {
  const t = value.replace(/\s+/g, " ").trim()
  return t.length > max ? t.slice(0, max).trim() : t
}

function firstLineParties(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (const line of lines.slice(0, 12)) {
    if (!VERSUS.test(line)) continue
    const parts = line.split(VERSUS).map((p) => clip(p.replace(/^[\d.)\-\s]+/, ""), MAX_PARTY_CHARS)).filter(Boolean)
    if (parts.length >= 2) return parts.slice(0, MAX_PARTIES)
  }
  const compact = text.slice(0, 800)
  if (!VERSUS.test(compact)) return []
  const parts = compact.split(VERSUS).map((p) => clip(p.replace(/^[\d.)\-\s]+/, "").split(/[\n,]/)[0] ?? "", MAX_PARTY_CHARS)).filter(Boolean)
  return parts.length >= 2 ? parts.slice(0, MAX_PARTIES) : []
}

function matchField(text: string, re: RegExp): string | null {
  const m = text.match(re)
  if (!m) return null
  const raw = (m[1] ?? m[0] ?? "").replace(/\s+/g, " ").trim()
  if (!raw) return null
  return clip(raw, MAX_FIELD_CHARS)
}

export function extractJudgmentMeta(text: string): JudgmentMeta {
  const parties = firstLineParties(text)
  const court = matchField(text, COURT)
  const decisionDate = matchField(text, DATED)
  const caseNumber = matchField(text, CASE_NUMBER)
  let coram = matchField(text, CORAM)
  if (coram === null && HONBLE.test(text)) {
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => HONBLE.test(l) && l.length <= MAX_FIELD_CHARS)
    coram = line ? clip(line, MAX_FIELD_CHARS) : null
  }
  return { parties, court, decisionDate, caseNumber, coram }
}
