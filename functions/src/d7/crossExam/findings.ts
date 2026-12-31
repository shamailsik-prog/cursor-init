/**
 * Deterministic comparison of witness statements against the record.
 * Dates, times, places and quantities only. Omissions only against facts in
 * issue entered by the lawyer. Quotes are exact source lines.
 */

import { createHash } from "node:crypto"
import type { ExtractedFact, FactKind, Finding, FindingKind, LineQuote, LoadedSource, SourceKind } from "./types"

const MONTHS: Record<string, string> = {
  january: "01",
  jan: "01",
  february: "02",
  feb: "02",
  march: "03",
  mar: "03",
  april: "04",
  apr: "04",
  may: "05",
  june: "06",
  jun: "06",
  july: "07",
  jul: "07",
  august: "08",
  aug: "08",
  september: "09",
  sept: "09",
  sep: "09",
  october: "10",
  oct: "10",
  november: "11",
  nov: "11",
  december: "12",
  dec: "12",
}

const DATE_ISO = /\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/g
const DATE_NUM = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/g
const DATE_WRITTEN =
  /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?\s+(\d{4})\b/gi
const TIME_RE = /\b(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/gi
const PLACE_RE = /\b(?:at|in|from)\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,3})\b/g
const QTY_MONEY = /\b(?:Rs\.?|PKR|USD|\$)\s*([\d,]+(?:\.\d+)?)\b/gi
const QTY_UNIT = /\b([\d,]+(?:\.\d+)?)\s*(acres?|kanals?|marlas?|kg|kilograms?|km|kilometres?|kilometers?|metres?|meters?|rupees?)\b/gi

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function year4(raw: string): string | null {
  if (raw.length === 4) return raw
  if (raw.length === 2) {
    const n = Number(raw)
    if (!Number.isInteger(n)) return null
    return n >= 70 ? `19${raw}` : `20${raw}`
  }
  return null
}

function dateKeys(day: number, month: number, year: string): string[] {
  if (month < 1 || month > 12 || day < 1 || day > 31) return []
  return [`${year}-${pad2(month)}-${pad2(day)}`]
}

function ambiguousDateKeys(a: number, b: number, year: string): string[] {
  const keys = new Set<string>()
  if (a > 12 && b >= 1 && b <= 12) {
    for (const k of dateKeys(a, b, year)) keys.add(k)
    return [...keys]
  }
  if (b > 12 && a >= 1 && a <= 12) {
    for (const k of dateKeys(b, a, year)) keys.add(k)
    return [...keys]
  }
  for (const k of dateKeys(a, b, year)) keys.add(k)
  for (const k of dateKeys(b, a, year)) keys.add(k)
  return [...keys]
}

function pushFact(
  out: ExtractedFact[],
  kind: FactKind,
  value: string,
  line: LineQuote,
  source: LoadedSource,
  ambiguous = false
): void {
  out.push({
    kind,
    value,
    line: line.line,
    quote: line.text,
    sourceKind: source.kind,
    sourceId: source.id,
    sourceTitle: source.title,
    page: source.pageConfirmed ? source.page : null,
    pageConfirmed: source.pageConfirmed,
    ...(ambiguous ? { ambiguous: true } : {}),
  })
}

export function extractFacts(source: LoadedSource): ExtractedFact[] {
  if (source.unread) return []
  const out: ExtractedFact[] = []
  for (const line of source.lines) {
    const text = line.text
    DATE_ISO.lastIndex = 0
    for (let m = DATE_ISO.exec(text); m !== null; m = DATE_ISO.exec(text)) {
      pushFact(out, "date", `${m[1]}-${m[2]}-${m[3]}`, line, source)
    }
    DATE_NUM.lastIndex = 0
    for (let m = DATE_NUM.exec(text); m !== null; m = DATE_NUM.exec(text)) {
      const year = year4(m[3]!)
      if (year === null) continue
      const a = Number(m[1])
      const b = Number(m[2])
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue
      const bothMonths = a >= 1 && a <= 12 && b >= 1 && b <= 12
      if (bothMonths && a !== b) {
        pushFact(out, "date", `ambiguous:${pad2(a)}/${pad2(b)}/${year}`, line, source, true)
        continue
      }
      for (const key of ambiguousDateKeys(a, b, year)) pushFact(out, "date", key, line, source)
    }
    DATE_WRITTEN.lastIndex = 0
    for (let m = DATE_WRITTEN.exec(text); m !== null; m = DATE_WRITTEN.exec(text)) {
      const month = MONTHS[m[2]!.toLowerCase()]
      const day = Number(m[1])
      const year = m[3]!
      if (!month || !Number.isInteger(day)) continue
      for (const key of dateKeys(day, Number(month), year)) pushFact(out, "date", key, line, source)
    }
    TIME_RE.lastIndex = 0
    for (let m = TIME_RE.exec(text); m !== null; m = TIME_RE.exec(text)) {
      let hour = Number(m[1])
      const minute = Number(m[2])
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59) continue
      const ampm = m[3]?.toLowerCase()
      if (ampm === "pm" && hour < 12) hour += 12
      if (ampm === "am" && hour === 12) hour = 0
      if (hour > 23) continue
      pushFact(out, "time", `${pad2(hour)}:${pad2(minute)}`, line, source)
    }
    PLACE_RE.lastIndex = 0
    for (let m = PLACE_RE.exec(text); m !== null; m = PLACE_RE.exec(text)) {
      const place = m[1]!.replace(/\s+/g, " ").trim()
      if (place.length < 3) continue
      pushFact(out, "place", place.toLowerCase(), line, source)
    }
    QTY_MONEY.lastIndex = 0
    for (let m = QTY_MONEY.exec(text); m !== null; m = QTY_MONEY.exec(text)) {
      const n = m[1]!.replace(/,/g, "")
      const token = m[0]!.toUpperCase()
      const unit = token.includes("USD") || token.includes("$") ? "USD" : "PKR"
      pushFact(out, "quantity", `${unit}:${n}`, line, source)
    }
    QTY_UNIT.lastIndex = 0
    for (let m = QTY_UNIT.exec(text); m !== null; m = QTY_UNIT.exec(text)) {
      const n = m[1]!.replace(/,/g, "")
      const unitRaw = m[2]!.toLowerCase()
      const unit = unitRaw.startsWith("rupee")
        ? "PKR"
        : unitRaw.startsWith("acre")
          ? "acre"
          : unitRaw.startsWith("kanal")
            ? "kanal"
            : unitRaw.startsWith("marla")
              ? "marla"
              : unitRaw === "kg" || unitRaw.startsWith("kilogram")
                ? "kg"
                : unitRaw === "km" || unitRaw.startsWith("kilometre") || unitRaw.startsWith("kilometer")
                  ? "km"
                  : "m"
      pushFact(out, "quantity", `${unit}:${n}`, line, source)
    }
  }
  return out
}

function findingId(kind: FindingKind, witnessQuote: string, recordQuote: string, issue: string): string {
  return createHash("sha256").update(`${kind}\0${witnessQuote}\0${recordQuote}\0${issue}`).digest("hex").slice(0, 16)
}

function sourceOf(fact: ExtractedFact): Finding["witnessSource"] {
  return {
    kind: fact.sourceKind,
    id: fact.sourceId,
    title: fact.sourceTitle,
    page: fact.pageConfirmed ? fact.page : null,
    pageConfirmed: fact.pageConfirmed,
  }
}

function lineOf(fact: ExtractedFact): LineQuote {
  return { line: fact.line, text: fact.quote }
}

export function findContradictionsAndAdmissions(witnessFacts: ExtractedFact[], recordFacts: ExtractedFact[]): Finding[] {
  const findings: Finding[] = []
  const kinds: FactKind[] = ["date", "time", "place", "quantity"]
  for (const kind of kinds) {
    const w = witnessFacts.filter((f) => f.kind === kind)
    const r = recordFacts.filter((f) => f.kind === kind)
    if (w.length === 0 || r.length === 0) continue
    const recordValues = new Set(r.map((f) => f.value))
    const witnessValues = new Set(w.map((f) => f.value))
    const seenAdmission = new Set<string>()
    for (const wf of w) {
      if (recordValues.has(wf.value)) {
        const match = r.find((rf) => rf.value === wf.value)
        if (!match) continue
        const admissionKey = `${kind}:${wf.value}:${wf.sourceId}:${match.sourceId}`
        if (seenAdmission.has(admissionKey)) continue
        seenAdmission.add(admissionKey)
        findings.push({
          findingId: findingId("admission", wf.quote, match.quote, wf.value),
          kind: "admission",
          factKind: kind,
          candidateForReview: true,
          witnessQuote: lineOf(wf),
          recordQuote: lineOf(match),
          witnessSource: sourceOf(wf),
          recordSource: sourceOf(match),
          factInIssue: null,
          note: `Candidate admission on ${kind} ${wf.value}.`,
        })
        continue
      }
      if (wf.ambiguous === true) continue
      const contra = r.find((rf) => rf.value !== wf.value && rf.ambiguous !== true)
      if (!contra) continue
      if (witnessValues.has(contra.value)) continue
      findings.push({
        findingId: findingId("contradiction", wf.quote, contra.quote, `${wf.value}|${contra.value}`),
        kind: "contradiction",
        factKind: kind,
        candidateForReview: true,
        witnessQuote: lineOf(wf),
        recordQuote: lineOf(contra),
        witnessSource: sourceOf(wf),
        recordSource: sourceOf(contra),
        factInIssue: null,
        note: `Candidate contradiction on ${kind}: witness ${wf.value} vs record ${contra.value}.`,
      })
    }
  }
  const seen = new Set<string>()
  return findings.filter((f) => {
    if (seen.has(f.findingId)) return false
    seen.add(f.findingId)
    return true
  })
}

function tokensOf(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? []
}

function dateTok(year: string, month: string, day: string): string {
  return `d${year}${month}${day}`
}

/** Collapse written, ISO and numeric dates to `dYYYYMMDD` tokens so 12 January 2024 matches 12/01/2024. */
function rewriteDates(text: string, ambiguous: "both" | "dmy" | "mdy"): string {
  let out = text
  DATE_WRITTEN.lastIndex = 0
  out = out.replace(DATE_WRITTEN, (full, day, month, year) => {
    const m = MONTHS[String(month).toLowerCase()]
    const d = Number(day)
    if (!m || !Number.isInteger(d)) return full
    return dateTok(String(year), m, pad2(d))
  })
  DATE_ISO.lastIndex = 0
  out = out.replace(DATE_ISO, (_full, year, month, day) => dateTok(String(year), String(month), String(day)))
  DATE_NUM.lastIndex = 0
  out = out.replace(DATE_NUM, (full, aRaw, bRaw, yRaw) => {
    const year = year4(String(yRaw))
    const a = Number(aRaw)
    const b = Number(bRaw)
    if (year === null || !Number.isInteger(a) || !Number.isInteger(b)) return full
    const bothMonths = a >= 1 && a <= 12 && b >= 1 && b <= 12
    if (bothMonths && a !== b) {
      const dmy = dateTok(year, pad2(b), pad2(a))
      const mdy = dateTok(year, pad2(a), pad2(b))
      if (ambiguous === "both") return `${dmy} ${mdy}`
      return ambiguous === "dmy" ? dmy : mdy
    }
    const keys = ambiguousDateKeys(a, b, year)
    return keys.length > 0 ? `d${keys[0]!.replaceAll("-", "")}` : full
  })
  return out
}

function hasConsecutive(hay: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || hay.length < needle.length) return false
  for (let i = 0; i <= hay.length - needle.length; i++) {
    if (needle.every((tok, j) => hay[i + j] === tok)) return true
  }
  return false
}

function containsIssue(text: string, issue: string): boolean {
  const trimmed = issue.trim()
  if (trimmed.length < 3) return false
  const hay = tokensOf(rewriteDates(text, "both"))
  for (const mode of ["dmy", "mdy"] as const) {
    const needle = tokensOf(rewriteDates(trimmed, mode))
    if (hasConsecutive(hay, needle)) return true
  }
  return false
}

export function findOmissions(
  factsInIssue: readonly string[],
  witnessSources: readonly LoadedSource[],
  recordSources: readonly LoadedSource[]
): Finding[] {
  const witnessText = witnessSources
    .filter((s) => !s.unread)
    .flatMap((s) => s.lines.map((l) => l.text))
    .join("\n")
  const findings: Finding[] = []
  for (const issue of factsInIssue) {
    const trimmed = issue.trim()
    if (trimmed.length < 3) continue
    if (containsIssue(witnessText, trimmed)) continue
    let recordHit: { source: LoadedSource; line: LineQuote } | null = null
    for (const source of recordSources) {
      if (source.unread) continue
      const line = source.lines.find((l) => containsIssue(l.text, trimmed))
      if (line) {
        recordHit = { source, line }
        break
      }
    }
    if (recordHit === null) continue
    findings.push({
      findingId: findingId("omission", "", recordHit.line.text, trimmed),
      kind: "omission",
      factKind: "issue",
      candidateForReview: true,
      witnessQuote: null,
      recordQuote: recordHit.line,
      witnessSource: null,
      recordSource: {
        kind: recordHit.source.kind as SourceKind,
        id: recordHit.source.id,
        title: recordHit.source.title,
        page: recordHit.source.pageConfirmed ? recordHit.source.page : null,
        pageConfirmed: recordHit.source.pageConfirmed,
      },
      factInIssue: trimmed,
      note: "Candidate omission against a fact in issue entered by counsel.",
    })
  }
  return findings
}
