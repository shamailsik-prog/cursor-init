/**
 * Deterministic, transparent ranking. No prediction percentages.
 * Score uses authorities, lawyer-accepted status, record support and unanswered counters.
 * Rejected points are already excluded. Nothing is invented.
 */

import type { ArgumentPointStatus } from "@/services/d5-1/argumentDraft"
import { VERIFY, type ExposedFlank, type FlankKind, type PlacedContention, type StrategyContention, type StrategyPlacement, type StrategyPlan } from "./types"
import type { Classification } from "@/platform/p1/types"

const LAW_NOTE = `${VERIFY} Any legal characterisation of a contention, authority or framing is for counsel.`

export type RankInput = {
  matterId: string
  setId: string
  classification: Classification
  contentions: StrategyContention[]
  recordTexts: string[]
  order: string[]
  lawyerResponses: Record<string, string>
}

function lawyerAccepted(status: ArgumentPointStatus): boolean {
  return status === "accepted" || status === "edited"
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((token) => token.length >= 5)
}

export function hasRecordSupport(contention: StrategyContention, recordTexts: readonly string[]): boolean {
  if (recordTexts.length === 0) return false
  const needles = tokens(`${contention.heading} ${contention.body}`)
  if (needles.length === 0) return false
  const hay = recordTexts.join("\n").toLowerCase()
  return needles.some((token) => hay.includes(token))
}

function countersFor(main: StrategyContention, all: readonly StrategyContention[]): StrategyContention[] {
  return all.filter((row) => row.kind === "counter" && row.linkedPointId === main.pointId)
}

function rebuttalsFor(counter: StrategyContention, all: readonly StrategyContention[]): StrategyContention[] {
  return all.filter((row) => row.kind === "rebuttal" && row.linkedPointId === counter.pointId)
}

export function scoreContention(
  contention: StrategyContention,
  all: readonly StrategyContention[],
  recordTexts: readonly string[]
): { score: number; reasons: string[]; unanswered: boolean; record: boolean } {
  const reasons: string[] = []
  let score = 0
  if (lawyerAccepted(contention.status)) {
    score += 2
    reasons.push("lawyer-accepted status")
  } else {
    reasons.push(`status ${contention.status}`)
  }
  if (contention.authorities.length > 0) {
    score += 2
    reasons.push(`${contention.authorities.length} listed authorit${contention.authorities.length === 1 ? "y" : "ies"}`)
  } else {
    reasons.push("no listed authority")
  }
  const record = hasRecordSupport(contention, recordTexts)
  if (record) {
    score += 1
    reasons.push("linked record support")
  } else {
    reasons.push("no linked record support")
  }
  const counters = countersFor(contention, all)
  const unanswered = counters.some((counter) => rebuttalsFor(counter, all).length === 0)
  if (unanswered) {
    score -= 2
    reasons.push("faces an unanswered counter")
  } else if (counters.length > 0) {
    reasons.push("linked counters have rebuttals")
  }
  return { score, reasons, unanswered, record }
}

function placementFor(score: number, isOpening: boolean): StrategyPlacement {
  if (isOpening) return "opening"
  if (score >= 2) return "main"
  if (score === 1) return "alternative"
  return "reserve"
}

function placeOne(
  contention: StrategyContention,
  all: readonly StrategyContention[],
  recordTexts: readonly string[],
  placement: StrategyPlacement,
  rank: number
): PlacedContention {
  const scored = scoreContention(contention, all, recordTexts)
  const counters = countersFor(contention, all).map((counter) => ({
    pointId: counter.pointId,
    heading: counter.heading,
    body: counter.body,
    rebuttals: rebuttalsFor(counter, all).map((reb) => ({
      pointId: reb.pointId,
      heading: reb.heading,
      body: reb.body,
    })),
  }))
  return {
    pointId: contention.pointId,
    placement,
    rank,
    heading: contention.heading,
    body: contention.body,
    status: contention.status,
    explanation: `${placement} because ${scored.reasons.join("; ")}. Framing restates the recorded heading only. ${LAW_NOTE}`,
    authorities: contention.authorities,
    counters,
    requiresVerification: true,
    lawNote: LAW_NOTE,
  }
}

function orderedMains(mains: StrategyContention[], scored: Map<string, number>, order: readonly string[]): StrategyContention[] {
  const byId = new Map(mains.map((row) => [row.pointId, row]))
  const seen = new Set<string>()
  const out: StrategyContention[] = []
  for (const id of order) {
    const row = byId.get(id)
    if (!row || seen.has(id)) continue
    seen.add(id)
    out.push(row)
  }
  const rest = mains
    .filter((row) => !seen.has(row.pointId))
    .sort((a, b) => {
      const diff = (scored.get(b.pointId) ?? 0) - (scored.get(a.pointId) ?? 0)
      if (diff !== 0) return diff
      return a.pointId.localeCompare(b.pointId)
    })
  return [...out, ...rest]
}

export function buildPlan(input: RankInput): StrategyPlan {
  const mains = input.contentions.filter((row) => row.kind === "main")
  const scored = new Map<string, number>()
  for (const row of mains) {
    scored.set(row.pointId, scoreContention(row, input.contentions, input.recordTexts).score)
  }
  const sequence = orderedMains(mains, scored, input.order)
  const openingSrc = sequence[0] ?? null
  const opening = openingSrc ? placeOne(openingSrc, input.contentions, input.recordTexts, "opening", 1) : null
  const main: PlacedContention[] = []
  const alternative: PlacedContention[] = []
  const reserve: PlacedContention[] = []
  let rank = 2
  for (const row of sequence.slice(1)) {
    const score = scored.get(row.pointId) ?? 0
    const placement = placementFor(score, false)
    const placed = placeOne(row, input.contentions, input.recordTexts, placement, rank)
    rank += 1
    if (placement === "main") main.push(placed)
    else if (placement === "alternative") alternative.push(placed)
    else reserve.push(placed)
  }
  const flanks: ExposedFlank[] = []
  for (const row of mains) {
    const scoredRow = scoreContention(row, input.contentions, input.recordTexts)
    const kinds: FlankKind[] = []
    if (row.authorities.length === 0) kinds.push("missing_authority")
    if (!scoredRow.record) kinds.push("missing_record")
    if (scoredRow.unanswered) kinds.push("unanswered_counter")
    if (kinds.length === 0) continue
    const response = input.lawyerResponses[row.pointId]
    flanks.push({
      pointId: row.pointId,
      heading: row.heading,
      kinds,
      explanation: `Exposed because ${kinds.join(", ")}. ${LAW_NOTE}`,
      lawyerResponse: typeof response === "string" && response.trim() !== "" ? response.trim() : null,
    })
  }
  return {
    matterId: input.matterId,
    setId: input.setId,
    classification: input.classification,
    stored: false,
    filed: false,
    transmitted: false,
    advisory: true,
    path: "deterministic",
    opening,
    main,
    alternative,
    reserve,
    flanks,
    lawNote: LAW_NOTE,
  }
}
