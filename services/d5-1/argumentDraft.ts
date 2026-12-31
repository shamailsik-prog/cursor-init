/**
 * Module 19 — deterministic argument draft from research-note citations only (spec §D Module 19).
 * No invented authorities: every corpus id must appear in the supplied citation rows.
 */
import { randomUUID } from "node:crypto"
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

/** Test guard: every point is tied to note corpus ids/locators or is explicitly unverified — no invented citations. */
export function validateGroundedArgumentPoints(
  points: readonly ArgumentPoint[],
  noteCorpusIds: ReadonlySet<string>,
  noteCitations: ReadonlySet<string>
): void {
  for (const point of points) {
    const hasVerifyMarker = point.body.includes(VERIFY)
    if (point.authorities.length === 0) {
      if (!hasVerifyMarker) {
        throw new Error(`point ${point.pointId} has no authorities and no ${VERIFY}`)
      }
      continue
    }
    for (const auth of point.authorities) {
      if (!noteCorpusIds.has(auth.corpusId)) {
        throw new Error(`fabricated corpus id ${auth.corpusId} on point ${point.pointId}`)
      }
      if (typeof auth.locator !== "string" || auth.locator.trim() === "") {
        throw new Error(`missing locator on authority ${auth.corpusId}`)
      }
    }
    if (!hasVerifyMarker) {
      for (const label of noteCitations) {
        if (label.length > 6 && point.body.includes(label) && !point.authorities.some((a) => (a.citation ?? "") === label)) {
          throw new Error(`body cites ${label} without authority row on point ${point.pointId}`)
        }
      }
    }
  }
}