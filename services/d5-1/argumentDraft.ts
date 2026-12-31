/**
 * Module 19 — deterministic argument draft from research-note citations only (spec §D Module 19).
 * No invented authorities: every corpus id must appear in the supplied citation rows.
 * Prose grounding delegates to the Module 20 / #351 D4 scanner (`extractCitations` → NFKC, digit fold, exact keys).
 */
import { randomUUID } from "node:crypto"
import { extractCitations, isUnrecognisedRef, normaliseCitation } from "@/services/d4-2/citations"
import type { CitationVerdict } from "@/services/d4-2/citationVerdict"

export type ArgumentPointKind = "main" | "counter" | "rebuttal" | "cross_exam"
export type ArgumentPointStatus = "suggested" | "accepted" | "edited" | "rejected"

export type ArgumentAuthorityRef = {
  corpusId: string
  citation: string | null
  locator: string
  treatment: CitationVerdict
  treatmentAlert: boolean
}

export type ArgumentPoint = {
  pointId: string
  kind: ArgumentPointKind
  heading: string
  body: string
  statutoryBasis: string | null
  authorities: ArgumentAuthorityRef[]
  anticipatedJudicialResponse: string | null
  status: ArgumentPointStatus
  requiresVerification: boolean
  linkedPointId: string | null
}

export type NoteCitationRow = {
  corpusId: string
  citation: string | null
  locator: string
  treatment: CitationVerdict
  treatmentAlert: boolean
  ratioLine?: string | null
}

const VERIFY = "[REQUIRES VERIFICATION]"

function treatmentBlocksSilentUse(treatment: CitationVerdict, treatmentAlert: boolean): boolean {
  // me-mutant:R19-M28
  return treatmentAlert || treatment === "OVERRULED" || treatment === "UNVERIFIED"
}

function citeLabel(row: NoteCitationRow): string {
  return row.citation && row.citation.trim() !== "" ? row.citation : row.corpusId
}

export function buildMainPoints(proposition: string, citations: readonly NoteCitationRow[]): ArgumentPoint[] {
  const points: ArgumentPoint[] = []
  let ground = 0
  for (const row of citations) {
    ground += 1
    const authority: ArgumentAuthorityRef = {
      corpusId: row.corpusId,
      citation: row.citation,
      locator: row.locator,
      treatment: row.treatment,
      treatmentAlert: row.treatmentAlert,
    }
    const flagged = treatmentBlocksSilentUse(row.treatment, row.treatmentAlert)
    const ratio =
      typeof row.ratioLine === "string" && row.ratioLine.trim() !== "" ? row.ratioLine.trim() : null
    const body = flagged
      ? `${VERIFY} Authority ${citeLabel(row)} (${row.locator}) carries a treatment alert (${row.treatment}). Do not rely on it silently; verify current good law before pleading.`
      : ratio !== null
        ? `On the research proposition («${proposition}»), ${citeLabel(row)} (${row.locator}) supports: ${ratio}`
        : `${VERIFY} ${citeLabel(row)} (${row.locator}) is tied to the proposition («${proposition}»); ratio text was not verified in corpus — verify before pleading.`
    points.push({
      pointId: randomUUID(),
      kind: "main",
      heading: `Ground ${ground}`,
      body,
      statutoryBasis: null,
      authorities: [authority],
      anticipatedJudicialResponse: flagged
        ? `${VERIFY} Bench may question reliance given treatment flag on ${citeLabel(row)}.`
        : null,
      status: "suggested",
      requiresVerification: flagged || ratio === null,
      linkedPointId: null,
    })
  }
  // me-mutant:R19-M26
  if (points.length === 0) {
    points.push({
      pointId: randomUUID(),
      kind: "main",
      heading: "No grounded authorities",
      body: `${VERIFY} The research note has no citations in force to ground arguments. Add verified authorities in Module 18 before generating arguments.`,
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: true,
      linkedPointId: null,
    })
  }
  return points
}

export function buildCounterPoints(proposition: string, mains: readonly ArgumentPoint[]): ArgumentPoint[] {
  const counters: ArgumentPoint[] = []
  let n = 0
  for (const main of mains) {
    if (main.kind !== "main" || main.status === "rejected") continue
    n += 1
    counters.push({
      pointId: randomUUID(),
      kind: "counter",
      heading: `Counter ${n}`,
      body: `${VERIFY} Opposing counsel's likely response to «${main.heading}» on «${proposition}» — to be verified against the record and the same authority bundle; no new citations added.`,
      statutoryBasis: null,
      authorities: main.authorities,
      anticipatedJudicialResponse: `${VERIFY} Court may test whether the counter defeats the ground anchored on ${
        main.authorities[0] ? main.authorities[0].citation ?? main.authorities[0].corpusId : "the cited authority"
      }.`,
      status: "suggested",
      requiresVerification: true,
      linkedPointId: main.pointId,
    })
  }
  return counters
}

export function buildRebuttalPoints(counters: readonly ArgumentPoint[]): ArgumentPoint[] {
  const out: ArgumentPoint[] = []
  let n = 0
  for (const counter of counters) {
    if (counter.kind !== "counter" || counter.status === "rejected") continue
    n += 1
    out.push({
      pointId: randomUUID(),
      kind: "rebuttal",
      heading: `Rebuttal ${n}`,
      body: `Reply to «${counter.heading}»: distinguish on the facts and re-assert the ratio from the authorities already in the research note; ${VERIFY} if the distinction is not on the record.`,
      statutoryBasis: null,
      authorities: counter.authorities,
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: true,
      linkedPointId: counter.pointId,
    })
  }
  return out
}

export function buildCrossExamQuestions(mains: readonly ArgumentPoint[]): ArgumentPoint[] {
  const out: ArgumentPoint[] = []
  let n = 0
  for (const main of mains) {
    if (main.kind !== "main" || main.status === "rejected") continue
    n += 1
    out.push({
      pointId: randomUUID(),
      kind: "cross_exam",
      heading: `Cross-examination ${n}`,
      body: `${VERIFY} Witness question linked to «${main.heading}» — formulate from the record; not a substitute for legal authority.`,
      statutoryBasis: null,
      authorities: main.authorities,
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: true,
      linkedPointId: main.pointId,
    })
  }
  return out
}

export type BuildMode = "main" | "counter" | "rebuttal" | "full"

export function mergePoints(existing: readonly ArgumentPoint[], added: readonly ArgumentPoint[]): ArgumentPoint[] {
  const ids = new Set(existing.map((p) => p.pointId))
  const out = [...existing]
  for (const p of added) {
    // me-mutant:R19-M27
    if (ids.has(p.pointId)) continue
    out.push(p)
    ids.add(p.pointId)
  }
  return out
}

export function exportArgumentDocument(
  proposition: string,
  points: readonly ArgumentPoint[]
): { format: "markdown"; text: string } {
  const lines: string[] = [`# Argument set`, ``, `Proposition: ${proposition}`, ``]
  for (const kind of ["main", "counter", "rebuttal", "cross_exam"] as const) {
    // me-mutant:R19-M25
    const section = points.filter((p) => p.kind === kind && p.status !== "rejected")
    if (section.length === 0) continue
    lines.push(`## ${kind.replace("_", " ")}`)
    for (const p of section) {
      lines.push(`### ${p.heading} (${p.status})`)
      lines.push(p.body)
      if (p.authorities.length > 0) {
        lines.push(
          `Authorities: ${p.authorities
            .map((a) => `${a.citation ?? a.corpusId} @ ${a.locator}${a.treatmentAlert ? " [treatment alert]" : ""}`)
            .join("; ")}`
        )
      }
      lines.push("")
    }
  }
  return { format: "markdown", text: lines.join("\n") }
}

export type NoteGroundingContext = {
  corpusIds: ReadonlySet<string>
  /** Canonical reported citations from the note (D4 extractor keys); locators are not mixed in. */
  citationAnchors: ReadonlySet<string>
  /** Pinpoints such as para 1 — validated on authorities, not used to clear prose citation tokens. */
  locatorLabels: ReadonlySet<string>
  /** Optional research-note proposition scanned with each point. */
  proposition?: string
}

function addCitationAnchor(anchors: Set<string>, raw: string | null | undefined): void {
  if (typeof raw !== "string" || raw.trim() === "") return
  // me-mutant:R19-M33
  const norm = normaliseCitation(raw.trim())
  if (norm !== null) anchors.add(norm)
}

export function noteGroundingContextFromCitations(
  rows: readonly { corpusId?: string; citation?: string | null; locator?: string | null }[],
  opts: { proposition?: string } = {}
): NoteGroundingContext {
  const corpusIds = new Set<string>()
  const citationAnchors = new Set<string>()
  const locatorLabels = new Set<string>()
  for (const row of rows) {
    if (typeof row.corpusId === "string" && row.corpusId !== "") corpusIds.add(row.corpusId)
    addCitationAnchor(citationAnchors, row.citation)
    if (typeof row.locator === "string" && row.locator.trim() !== "") locatorLabels.add(row.locator.trim())
  }
  return { corpusIds, citationAnchors, locatorLabels, proposition: opts.proposition }
}

function fieldSkipsCitationScan(text: string | null | undefined): boolean {
  return typeof text === "string" && text.includes(VERIFY)
}

function citationTokensInText(text: string): string[] {
  if (text.trim() === "") return []
  return extractCitations(text)
}

function scanPointCitationTokens(
  point: ArgumentPoint,
  ctx: NoteGroundingContext,
  opts: { includeProposition?: boolean } = {}
): string[] {
  const fields = [point.body, point.heading, point.statutoryBasis, point.anticipatedJudicialResponse]
  if (opts.includeProposition !== false && ctx.proposition) fields.push(ctx.proposition)
  const tokens: string[] = []
  for (const field of fields) {
    if (fieldSkipsCitationScan(field)) continue
    tokens.push(...citationTokensInText(field ?? ""))
  }
  return [...new Set(tokens)]
}

function scanPointBodyCitationTokens(point: ArgumentPoint): string[] {
  const fields = [point.body, point.heading, point.statutoryBasis, point.anticipatedJudicialResponse]
  const tokens: string[] = []
  for (const field of fields) {
    if (fieldSkipsCitationScan(field)) continue
    tokens.push(...citationTokensInText(field ?? ""))
  }
  return [...new Set(tokens)]
}

function assertProseCitationsAnchored(tokens: readonly string[], ctx: NoteGroundingContext): void {
  for (const token of tokens) {
    // me-mutant:D19-1
    if (isUnrecognisedRef(token)) {
      throw new Error("grounding: unanchored reporter citation in point body")
    }
    if (!ctx.citationAnchors.has(token)) {
      throw new Error("grounding: unanchored reporter citation in point body")
    }
  }
}

// me-mutant:D19-5
function assertAnchoredCitationsHaveAuthorities(
  tokens: readonly string[],
  authoritiesLen: number,
  point: ArgumentPoint,
  ctx: NoteGroundingContext
): void {
  if (authoritiesLen > 0) return
  const anchoredInProse = tokens.filter((t) => !isUnrecognisedRef(t) && ctx.citationAnchors.has(t))
  if (anchoredInProse.length === 0) return
  const skip =
    fieldSkipsCitationScan(point.body) &&
    fieldSkipsCitationScan(point.heading) &&
    fieldSkipsCitationScan(point.statutoryBasis) &&
    fieldSkipsCitationScan(point.anticipatedJudicialResponse)
  if (!skip) throw new Error("grounding: body cites reporters without authorities")
}

/** Production + tests: reject or flag points that cite authorities outside the research note. */
export function enforceGroundedArgumentPoints(points: readonly ArgumentPoint[], ctx: NoteGroundingContext): ArgumentPoint[] {
  const out: ArgumentPoint[] = []
  for (const point of points) {
    const tokens = scanPointCitationTokens(point, ctx, { includeProposition: true })
    assertProseCitationsAnchored(tokens, ctx)
    const authorities = []
    for (const auth of point.authorities) {
      if (!ctx.corpusIds.has(auth.corpusId)) {
        throw new Error(`grounding: fabricated corpus id ${auth.corpusId}`)
      }
      if (typeof auth.locator !== "string" || auth.locator.trim() === "") {
        throw new Error(`grounding: missing locator on ${auth.corpusId}`)
      }
      const locator = auth.locator.trim()
      if (!ctx.locatorLabels.has(locator) && locator !== auth.corpusId) {
        throw new Error(`grounding: authority locator ${locator} not on note`)
      }
      if (auth.citation !== null && auth.citation.trim() !== "") {
        const norm = normaliseCitation(auth.citation.trim())
        if (norm === null || !ctx.citationAnchors.has(norm)) {
          throw new Error(`grounding: authority citation ${auth.citation} not on note`)
        }
      }
      authorities.push(auth)
    }
    const bodyTokens = scanPointBodyCitationTokens(point)
    assertAnchoredCitationsHaveAuthorities(bodyTokens, authorities.length, point, ctx)
    out.push({ ...point, authorities })
  }
  return out
}

export function assertGroundedArgumentPoints(points: readonly ArgumentPoint[], ctx: NoteGroundingContext): void {
  enforceGroundedArgumentPoints(points, ctx)
}

/** @deprecated use assertGroundedArgumentPoints */
export function validateGroundedArgumentPoints(
  points: readonly ArgumentPoint[],
  noteCorpusIds: ReadonlySet<string>,
  noteCitations: ReadonlySet<string>
): void {
  const citationAnchors = new Set<string>()
  const locatorLabels = new Set<string>()
  for (const label of noteCitations) {
    const norm = normaliseCitation(label)
    if (norm !== null) citationAnchors.add(norm)
    else locatorLabels.add(label)
  }
  assertGroundedArgumentPoints(points, { corpusIds: noteCorpusIds, citationAnchors, locatorLabels })
}