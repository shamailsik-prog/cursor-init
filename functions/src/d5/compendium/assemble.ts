/**
 * Deterministic assembly of a Module 20 citation package.
 * No P1 call on this path: Module 18 already ran research; extracts come from the corpus.
 */
import type { Classification } from "@/platform/p1/types"
import { rankOf } from "../../p5/classification"
import type { CompendiumAuthority, CompendiumNote } from "./types"

const OVERRULED = new Set(["OVERRULED", "overruled"])
const DOUBTED = new Set(["DOUBTED", "doubted"])
const UNVERIFIED = new Set(["UNVERIFIED", "PENDING", "unverified"])

export function treatmentFlag(treatment: string | null | undefined): CompendiumAuthority["treatmentFlag"] {
  const raw = (treatment ?? "").trim()
  if (OVERRULED.has(raw) || raw.toLowerCase() === "overruled") return "overruled"
  if (DOUBTED.has(raw) || /doubt/i.test(raw)) return "doubted"
  if (UNVERIFIED.has(raw)) return "unverified"
  return null
}

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"
const FAIL_CLOSED_UNRESOLVED: Classification = "privileged"

export function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (rankOf(label) > rankOf(best)) best = label
  }
  return best
}

/** Never lower a stored label on rebuild, re-run, save or version (L17.3 #20). */
export function neverLower(prior: Classification | null, next: Classification): Classification {
  if (prior === null) return next
  return rankOf(prior) >= rankOf(next) ? prior : next
}

/** Withdrawn or unresolvable authorities count as at least the prior max, floor privileged. */
export function unresolvableRowLabel(priorMax: Classification | null): Classification {
  const floor = priorMax ?? FAIL_CLOSED_UNRESOLVED
  return maxClassification(floor, FAIL_CLOSED_UNRESOLVED)
}

/** Only a corpus-resolved authority (non-empty corpus id) is grounded. A locator or pin citation is not. */
export function isCorpusResolved(row: Pick<CompendiumAuthority, "corpusId">): boolean {
  return typeof row.corpusId === "string" && row.corpusId.trim() !== ""
}

export function groundAuthority(row: CompendiumAuthority): CompendiumAuthority {
  if (isCorpusResolved(row)) return row
  const extract = row.extract && row.extract.includes(REQUIRES_VERIFICATION) ? row.extract : `${REQUIRES_VERIFICATION}${row.extract ? ` ${row.extract}` : ""}`
  return { ...row, extract, locator: REQUIRES_VERIFICATION }
}

/** Longest reporters first so PCrLJ is not read as a short token. Tokens already live in citations.ts / corpus. */
const REPORTER_ALT = "PCrLJ|PTCL|SCMR|PLD|PLC|MLD|YLR|NLR|PTD|PLJ|CLD|CLC|AIR|KLR"
const COURT_RUN = "(?:\\s+\\(?[A-Za-z][A-Za-z.&]*\\)?){0,3}"
const REPORTER_FIRST = new RegExp(`\\b(${REPORTER_ALT}),?\\s+(\\d{4})(${COURT_RUN})\\s+(\\d+)\\b`, "gi")
const YEAR_FIRST = new RegExp(`\\b(\\d{4})\\s+(${REPORTER_ALT}),?(${COURT_RUN})\\s+(\\d+)\\b`, "gi")
const SPACED_REPORTERS = REPORTER_ALT.split("|")

export function foldCitationText(value: string): string {
  let out = value
    .normalize("NFKC")
    .replace(/[٠-٩]/gu, (d) => String.fromCharCode(d.charCodeAt(0) - 0x0660 + 0x30))
    .replace(/[۰-۹]/gu, (d) => String.fromCharCode(d.charCodeAt(0) - 0x06f0 + 0x30))
  for (const token of SPACED_REPORTERS) {
    out = out.replace(new RegExp(`\\b${token.split("").join("\\s+")}\\b`, "gi"), token)
  }
  return out
}

function foldCourt(raw: string): string {
  return raw.trim().toLowerCase().replace(/[().]/g, "").replace(/\s+/g, " ").trim()
}

function citeKey(reporter: string, year: string, court: string, page: string): string {
  return `${reporter.toLowerCase()}|${year}|${foldCourt(court)}|${page}`
}

type CiteSpan = { start: number; end: number; key: string }

function spansIn(folded: string): CiteSpan[] {
  const found: CiteSpan[] = []
  const push = (re: RegExp, yearFirst: boolean) => {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(folded))) {
      const raw = match[0]
      const reporter = yearFirst ? match[2]! : match[1]!
      const year = yearFirst ? match[1]! : match[2]!
      const court = match[3] ?? ""
      const page = match[4]!
      found.push({ start: match.index, end: match.index + raw.length, key: citeKey(reporter, year, court, page) })
    }
  }
  push(REPORTER_FIRST, false)
  push(YEAR_FIRST, true)
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const kept: CiteSpan[] = []
  let cursor = -1
  for (const span of found) {
    if (span.start < cursor) continue
    kept.push(span)
    cursor = span.end
  }
  return kept
}

export function resolvedCitations(rows: readonly Pick<CompendiumAuthority, "corpusId" | "citation">[]): Set<string> {
  const out = new Set<string>()
  for (const row of rows) {
    if (!isCorpusResolved(row) || row.citation.trim() === "") continue
    const spans = spansIn(foldCitationText(row.citation))
    if (spans.length === 0) out.add(`exact:${foldCitationText(row.citation).trim().toLowerCase()}`)
    else for (const span of spans) out.add(span.key)
  }
  return out
}

/** Mark citation-like strings in note prose that did not resolve to a corpus id. */
export function markUnresolvedProse(text: string | null, resolved: Set<string>): string | null {
  if (text == null || text === "") return text
  const folded = foldCitationText(text)
  const spans = spansIn(folded)
  if (spans.length === 0) return folded
  let out = folded
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    const after = out.slice(span.end, span.end + REQUIRES_VERIFICATION.length + 2)
    if (after.includes(REQUIRES_VERIFICATION) || resolved.has(span.key)) continue
    out = `${out.slice(0, span.end)} ${REQUIRES_VERIFICATION}${out.slice(span.end)}`
  }
  return out
}

export function markNoteProse(note: CompendiumNote, resolved: Set<string>): CompendiumNote {
  const statutes = Array.isArray(note.statutes) ? note.statutes : []
  const removed = Array.isArray(note.removed) ? note.removed : []
  const limitations = Array.isArray(note.limitations) ? note.limitations : []
  return {
    ...note,
    proposition: markUnresolvedProse(note.proposition, resolved) ?? "",
    area: markUnresolvedProse(note.area, resolved),
    forum: markUnresolvedProse(note.forum, resolved),
    settledPosition: markUnresolvedProse(note.settledPosition, resolved),
    split: markUnresolvedProse(note.split, resolved),
    qualifications: markUnresolvedProse(note.qualifications, resolved),
    leadingAuthority: markUnresolvedProse(note.leadingAuthority, resolved),
    statutes: statutes.map((row) => ({
      ...row,
      reference: markUnresolvedProse(row.reference, resolved) ?? row.reference,
      asAtEdition: markUnresolvedProse(row.asAtEdition, resolved),
      line: markUnresolvedProse(row.line, resolved),
    })),
    removed: removed.map((row) => ({
      ...row,
      citation: markUnresolvedProse(row.citation, resolved) ?? row.citation,
    })),
    limitations: limitations.map((line) => markUnresolvedProse(line, resolved) ?? line),
  }
}

export function corpusExtract(headnotes: string | null, summary: string | null, fullText: string | null): string | null {
  for (const text of [headnotes, summary]) {
    if (typeof text === "string" && text.trim() !== "") {
      const line = text.trim().split(/\n/)[0]?.trim() ?? ""
      if (line.length > 0) return line.slice(0, 480)
    }
  }
  if (typeof fullText === "string" && fullText.trim() !== "") {
    const line = fullText.trim().split(/\n/)[0]?.trim() ?? ""
    if (line.length > 0) return line.slice(0, 480)
  }
  return null
}

export function orderAuthorities(rows: CompendiumAuthority[]): CompendiumAuthority[] {
  return rows.map((row, i) => ({ ...row, order: i + 1 }))
}

/** Deduplicate by corpus id, then by normalised citation. Note citations keep order; pins append. */
export function mergeAuthorities(noteRows: CompendiumAuthority[], pinRows: CompendiumAuthority[]): CompendiumAuthority[] {
  const seenCorpus = new Set<string>()
  const seenCitation = new Set<string>()
  const out: CompendiumAuthority[] = []
  for (const row of [...noteRows, ...pinRows]) {
    const citationKey = row.citation.trim().toLowerCase()
    if (row.corpusId && seenCorpus.has(row.corpusId)) continue
    if (citationKey && seenCitation.has(citationKey)) continue
    if (row.corpusId) seenCorpus.add(row.corpusId)
    if (citationKey) seenCitation.add(citationKey)
    out.push(row)
  }
  return orderAuthorities(out)
}

export function emptyNote(proposition: string): CompendiumNote {
  return {
    proposition,
    area: null,
    forum: null,
    asAtDate: null,
    settledPosition: null,
    split: null,
    qualifications: null,
    leadingAuthority: null,
    statutes: [],
    removed: [],
    limitations: [],
  }
}

export function renderCompendiumBody(title: string, note: CompendiumNote, authorities: CompendiumAuthority[]): string {
  const lines: string[] = [title, ""]
  lines.push("1. Proposition", note.proposition || "[REQUIRES VERIFICATION] No proposition stored on the research note.", "")
  lines.push("2. Position")
  lines.push(note.settledPosition || "No stored position on the research note. This report does not invent one.", "")
  if (note.split) {
    lines.push("3. Where courts differ", note.split, "")
  }
  lines.push("4. Leading authority")
  lines.push(note.leadingAuthority || authorities[0]?.citation || "None numbered.", "")
  lines.push("5. Authorities relied on")
  if (authorities.length === 0) {
    lines.push("No corpus-backed authorities on this note or matter pins.")
  } else {
    for (const row of authorities) {
      const flag = row.treatmentFlag ? ` [${row.treatmentFlag.toUpperCase()}]` : ""
      lines.push(
        `${row.order}. ${row.citation}${flag} — ${row.court ?? "court not in corpus"} (${row.decisionDate ?? "date not in corpus"}); locator ${row.locator}`
      )
      if (row.extract) lines.push(`   Extract: ${row.extract}`)
      else lines.push(`   Extract: not in library — verify manually ${REQUIRES_VERIFICATION}`)
    }
  }
  lines.push("")
  lines.push("6. Statutory provisions")
  if (note.statutes.length === 0) lines.push("None stored on the research note.")
  else {
    for (const s of note.statutes) {
      lines.push(`- ${s.reference}${s.asAtEdition ? ` (edition ${s.asAtEdition})` : ""}${s.line ? `: ${s.line}` : ""}`)
    }
  }
  lines.push("")
  lines.push("7. Removed authorities")
  if (note.removed.length === 0) lines.push("None.")
  else {
    for (const r of note.removed) {
      lines.push(`- ${r.citation}${r.reason ? ` (${r.reason})` : ""}`)
    }
  }
  lines.push("")
  lines.push("8. Qualifications")
  lines.push(note.qualifications || "None stored.")
  lines.push("")
  lines.push("9. Limitations")
  const limits = [...note.limitations]
  if (authorities.some((a) => a.treatmentFlag === "overruled" || a.treatmentFlag === "doubted")) {
    limits.push("One or more authorities are flagged overruled or doubted. They stay listed; they are not recommended as binding.")
  }
  if (limits.length === 0) lines.push("None stored.")
  else for (const item of limits) lines.push(`- ${item}`)
  lines.push("")
  lines.push("10. Footer")
  lines.push(`Forum ${note.forum ?? "unspecified"}; area ${note.area ?? "unspecified"}; as-at ${note.asAtDate ?? "unspecified"}.`)
  lines.push("Download only. Not a filing and not transmitted to any court.")
  return lines.join("\n")
}
