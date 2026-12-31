/**
 * Module 19 — deterministic argument draft from research-note citations only (spec §D Module 19).
 * No invented authorities: every corpus id must appear in the supplied citation rows.
 * Prose grounding delegates to the Module 20 / #351 D4 scanner (`extractCitations` → NFKC, digit fold, exact keys).
 */
import { randomUUID } from "node:crypto"
import { UNRECOGNISED_PREFIX, extractCitations, isUnrecognisedRef, normaliseCitation } from "@/services/d4-2/citations"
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

/** Year-first canonical keys for continuous reporters when the proposition uses reporter-first order (SCMR 2099 4401). */
const REPORTER_FIRST_CONTINUOUS_RE =
  /\b(SCMR|SCR|CLC|YLR|MLD|PCrLJ|PTD|PTCL|CLD|GBLR|PLC)\s+((?:19|20)\d{2})\s+(\d+)\b/giu

function stripQuotedProposition(text: string, proposition?: string): string {
  if (!proposition || proposition.trim() === "") return text
  const quoted = `«${proposition}»`
  if (!text.includes(quoted)) return text
  return text.split(quoted).join(" ")
}

function anchorKeyForToken(token: string): string | null {
  const n = normaliseCitation(token)
  return n ?? token
}

function noteAnchorHasKey(noteAnchors: ReadonlySet<string>, key: string): boolean {
  return noteAnchors.has(key)
}

/** Every reporter key asserted in `text` must already be in corpus-backed note anchors (no self-vouch from proposition). */
function assertCorpusBackedCitationKeys(
  text: string,
  noteAnchors: ReadonlySet<string>,
  label: string
): void {
  const seen = new Set<string>()
  for (const token of extractCitations(text)) {
    if (isUnrecognisedRef(token)) {
      const inner = token.slice(UNRECOGNISED_PREFIX.length).trim()
      const embedded = extractCitations(inner).filter((t) => !isUnrecognisedRef(t))
      if (embedded.length === 0) {
        let reporterFirstAnchored = false
        for (const match of inner.matchAll(REPORTER_FIRST_CONTINUOUS_RE)) {
          const canonical = `${match[2]} ${match[1]!.toUpperCase()} ${match[3]}`
          const key = anchorKeyForToken(canonical)
          if (key !== null && noteAnchorHasKey(noteAnchors, key)) {
            reporterFirstAnchored = true
            seen.add(key)
          }
        }
        if (!reporterFirstAnchored) {
          throw new Error(`grounding: ${label} unanchored reporter citation in point body`)
        }
        continue
      }
      for (const strict of embedded) {
        const key = anchorKeyForToken(strict)
        if (key === null || !noteAnchorHasKey(noteAnchors, key)) {
          throw new Error(`grounding: ${label} unanchored reporter citation in point body`)
        }
        seen.add(key)
      }
      continue
    }
    const key = anchorKeyForToken(token)
    if (key === null || !noteAnchorHasKey(noteAnchors, key)) {
      throw new Error(`grounding: ${label} unanchored reporter citation in point body`)
    }
    seen.add(key)
  }
  for (const match of text.matchAll(REPORTER_FIRST_CONTINUOUS_RE)) {
    const canonical = `${match[2]} ${match[1]!.toUpperCase()} ${match[3]}`
    const key = anchorKeyForToken(canonical)
    if (key === null || !noteAnchorHasKey(noteAnchors, key)) {
      throw new Error(`grounding: ${label} unanchored reporter citation in point body`)
    }
    seen.add(key)
  }
}

function propositionQuoteMayBeStripped(ctx: NoteGroundingContext): boolean {
  // me-mutant:R19-M40strip
  const p = ctx.proposition?.trim()
  if (!p) return false
  try {
    assertCorpusBackedCitationKeys(p, ctx.citationAnchors, "proposition")
    return true
  } catch {
    return false
  }
}

function citationTokenAnchored(token: string, anchors: ReadonlySet<string>, depth = 0): boolean {
  if (!isUnrecognisedRef(token)) {
    const key = anchorKeyForToken(token)
    return key !== null && noteAnchorHasKey(anchors, key)
  }
  if (depth > 6) return false
  const inner = token.slice(UNRECOGNISED_PREFIX.length).trim()
  const embedded = extractCitations(inner).filter((t) => !isUnrecognisedRef(t))
  if (embedded.length === 0) {
    for (const match of inner.matchAll(REPORTER_FIRST_CONTINUOUS_RE)) {
      const canonical = `${match[2]} ${match[1]!.toUpperCase()} ${match[3]}`
      const key = anchorKeyForToken(canonical)
      if (key !== null && noteAnchorHasKey(anchors, key)) return true
    }
    return false
  }
  if (!embedded.every((t) => citationTokenAnchored(t, anchors, depth + 1))) return false
  const nestedUnrec = extractCitations(inner).filter(isUnrecognisedRef)
  return nestedUnrec.every((u) => citationTokenAnchored(u, anchors, depth + 1))
}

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
      body: `${VERIFY} Opposing counsel's likely response to «${main.heading}» — to be verified against the record and the same authority bundle; no new citations added.`,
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

function dedupeCitationTokens(tokens: readonly string[]): string[] {
  const recognisedExact = new Set<string>()
  for (const t of tokens) {
    if (isUnrecognisedRef(t)) continue
    recognisedExact.add(t)
    const norm = normaliseCitation(t)
    if (norm !== null) recognisedExact.add(norm)
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of tokens) {
    if (isUnrecognisedRef(t)) {
      const inner = t.slice(UNRECOGNISED_PREFIX.length).trim()
      const innerNorm = normaliseCitation(inner)
      if (recognisedExact.has(inner) || (innerNorm !== null && recognisedExact.has(innerNorm))) continue
    }
    if (seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

function citationTokensInText(text: string): string[] {
  if (text.trim() === "") return []
  return dedupeCitationTokens(extractCitations(text))
}

function fieldHasUnanchoredCitation(
  text: string | null | undefined,
  ctx: NoteGroundingContext,
  mode: "read" | "write" = "read"
): boolean {
  if (typeof text !== "string" || text.trim() === "") return false
  let scanText = text
  if (mode === "write" && propositionQuoteMayBeStripped(ctx)) {
    scanText = stripQuotedProposition(text, ctx.proposition)
  }
  if (mode === "read" && ctx.proposition?.trim() && !propositionQuoteMayBeStripped(ctx)) {
    if (text.includes(`«${ctx.proposition}»`)) return true
  }
  for (const token of citationTokensInText(scanText)) {
    if (!citationTokenAnchored(token, ctx.citationAnchors)) return true
  }
  return false
}

function markFieldFabricated(text: string): string {
  if (text.trim() === "") return text
  if (text.includes(VERIFY)) return text
  return `${VERIFY} ${text}`
}

/** Read path: flag legacy fabricated prose and authorities without rejecting the whole set. */
// me-mutant:R19-M41
export function softenPointsForRead(points: readonly ArgumentPoint[], ctx: NoteGroundingContext): ArgumentPoint[] {
  const propositionPoisoned = Boolean(ctx.proposition?.trim() && !propositionQuoteMayBeStripped(ctx))
  return points.map((point) => {
    const heading = fieldHasUnanchoredCitation(point.heading, ctx, "read")
      ? markFieldFabricated(point.heading)
      : point.heading
    let body = fieldHasUnanchoredCitation(point.body, ctx, "read") ? markFieldFabricated(point.body) : point.body
    if (
      propositionPoisoned &&
      typeof ctx.proposition === "string" &&
      point.body.includes(`«${ctx.proposition}»`) &&
      !body.includes(VERIFY)
    ) {
      body = markFieldFabricated(body)
    }
    const statutoryBasis =
      point.statutoryBasis !== null && fieldHasUnanchoredCitation(point.statutoryBasis, ctx, "read")
        ? markFieldFabricated(point.statutoryBasis)
        : point.statutoryBasis
    const anticipatedJudicialResponse =
      point.anticipatedJudicialResponse !== null &&
      fieldHasUnanchoredCitation(point.anticipatedJudicialResponse, ctx, "read")
        ? markFieldFabricated(point.anticipatedJudicialResponse)
        : point.anticipatedJudicialResponse
    const authorities = point.authorities.map((auth) => {
      // me-mutant:R19-M42
      const locator = typeof auth.locator === "string" ? auth.locator.trim() : ""
      const citationRaw = auth.citation !== null && auth.citation.trim() !== "" ? auth.citation.trim() : null
      const citationNorm = citationRaw !== null ? normaliseCitation(citationRaw) : null
      const fabricated =
        !ctx.corpusIds.has(auth.corpusId) ||
        locator === "" ||
        (citationRaw !== null && citationNorm === null) ||
        (!ctx.locatorLabels.has(locator) && locator !== auth.corpusId) ||
        (citationNorm !== null && !ctx.citationAnchors.has(citationNorm))
      const treatment = fabricated ? "UNVERIFIED" : auth.treatment
      return { ...auth, treatment }
    })
    const requiresVerification =
      point.requiresVerification ||
      heading.includes(VERIFY) ||
      body.includes(VERIFY) ||
      (statutoryBasis?.includes(VERIFY) ?? false) ||
      (anticipatedJudicialResponse?.includes(VERIFY) ?? false) ||
      authorities.some((a) => a.treatment === "UNVERIFIED")
    return {
      ...point,
      heading,
      body,
      statutoryBasis,
      anticipatedJudicialResponse,
      authorities,
      requiresVerification,
    }
  })
}

function scanPointCitationTokens(
  point: ArgumentPoint,
  ctx: NoteGroundingContext,
  opts: { includeProposition?: boolean } = {}
): string[] {
  const prop = ctx.proposition
  const stripQuote = propositionQuoteMayBeStripped(ctx)
  const fields = [
    stripQuote ? stripQuotedProposition(point.body ?? "", prop) : (point.body ?? ""),
    point.heading,
    point.statutoryBasis,
    point.anticipatedJudicialResponse,
  ]
  if (opts.includeProposition !== false && prop) fields.push(prop)
  const tokens: string[] = []
  for (const field of fields) {
    tokens.push(...citationTokensInText(field ?? ""))
  }
  return [...new Set(tokens)]
}

function scanPointBodyCitationTokens(point: ArgumentPoint, ctx: NoteGroundingContext): string[] {
  const prop = ctx.proposition
  const stripQuote = propositionQuoteMayBeStripped(ctx)
  const fields = [
    stripQuote ? stripQuotedProposition(point.body ?? "", prop) : (point.body ?? ""),
    point.heading,
    point.statutoryBasis,
    point.anticipatedJudicialResponse,
  ]
  const tokens: string[] = []
  for (const field of fields) {
    tokens.push(...citationTokensInText(field ?? ""))
  }
  return [...new Set(tokens)]
}

function assertProseCitationsAnchored(tokens: readonly string[], ctx: NoteGroundingContext): void {
  for (const token of tokens) {
    // me-mutant:D19-1
    if (!citationTokenAnchored(token, ctx.citationAnchors)) {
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
  throw new Error("grounding: body cites reporters without authorities")
}

/** Production + tests: reject or flag points that cite authorities outside the research note. */
export function enforceGroundedArgumentPoints(points: readonly ArgumentPoint[], ctx: NoteGroundingContext): ArgumentPoint[] {
  // me-mutant:R19-M40prop
  if (typeof ctx.proposition === "string" && ctx.proposition.trim() !== "") {
    assertCorpusBackedCitationKeys(ctx.proposition, ctx.citationAnchors, "proposition")
  }
  const out: ArgumentPoint[] = []
  for (const point of points) {
    // me-mutant:R19-M40scan
    const scanProposition =
      point.kind === "main" || point.kind === "counter" || point.kind === "rebuttal"
    const tokens = scanPointCitationTokens(point, ctx, { includeProposition: scanProposition })
    assertProseCitationsAnchored(tokens, ctx)
    const authorities = []
    for (const auth of point.authorities) {
      if (!ctx.corpusIds.has(auth.corpusId)) {
        throw new Error(`grounding: fabricated corpus id ${auth.corpusId}`)
      }
      // me-mutant:R19-M26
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
    const bodyTokens = scanPointBodyCitationTokens(point, ctx)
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