/**
 * L11.2 Argument Strategist types.
 * Advisory deployment plan only. Nothing is stored.
 */

import type { Classification } from "@/platform/p1/types"
import type { ArgumentPointKind, ArgumentPointStatus } from "@/services/d5-1/argumentDraft"

export const VERIFY = "[REQUIRES VERIFICATION]"

export const STRATEGY_PLACEMENTS = ["opening", "main", "alternative", "reserve"] as const
export type StrategyPlacement = (typeof STRATEGY_PLACEMENTS)[number]

export const FLANK_KINDS = ["missing_authority", "missing_record", "unanswered_counter"] as const
export type FlankKind = (typeof FLANK_KINDS)[number]

export type StrategyInputSet = {
  setId: string
  noteId: string
  proposition: string
  currentVersion: number
  classification: Classification
  pointCount: number
}

export type StrategyContention = {
  pointId: string
  kind: ArgumentPointKind
  heading: string
  body: string
  status: ArgumentPointStatus
  authorities: Array<{ corpusId: string; citation: string | null; locator: string }>
  linkedPointId: string | null
  lawyerAdded: boolean
}

export type PlacedContention = {
  pointId: string
  placement: StrategyPlacement
  rank: number
  heading: string
  body: string
  status: ArgumentPointStatus
  explanation: string
  authorities: StrategyContention["authorities"]
  counters: Array<{ pointId: string; heading: string; body: string; rebuttals: Array<{ pointId: string; heading: string; body: string }> }>
  requiresVerification: true
  lawNote: string
}

export type ExposedFlank = {
  pointId: string
  heading: string
  kinds: FlankKind[]
  explanation: string
  lawyerResponse: string | null
}

export type StrategyPlan = {
  matterId: string
  setId: string
  classification: Classification
  stored: false
  filed: false
  transmitted: false
  advisory: true
  path: "deterministic"
  opening: PlacedContention | null
  main: PlacedContention[]
  alternative: PlacedContention[]
  reserve: PlacedContention[]
  flanks: ExposedFlank[]
  lawNote: string
}
