import type { Classification } from "@/platform/p1/types"

export const DRAFT_CRITIQUES = "draft_critiques"
export const CRITIQUE_KINDS = ["draft", "paste", "docx"] as const
export const NON_DRAFT_CRITIQUE_KINDS = ["paste", "docx"] as const
export const SUGGESTION_STATUSES = ["open", "accepted", "dismissed"] as const
export const CONTENTION_MARKS = ["supported", "weak", "unsupported"] as const
export const READINESS_VERDICTS = ["not_ready", "needs_work", "ready_for_partner_review"] as const
export const MAX_SOURCE_CHARS = 80_000
export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"
export const ADVISORY_BANNER =
  "Advisory only. This critique does not change, approve, or replace the saved draft, the citation gate, or the approval gate."
export const SUPPORTED_REASON =
  "Supported means the draft text itself contains supporting material for this contention. It does not mean the legal position is correct."

export type CritiqueKind = (typeof CRITIQUE_KINDS)[number]
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number]
export type ContentionMark = (typeof CONTENTION_MARKS)[number]
export type ReadinessVerdict = (typeof READINESS_VERDICTS)[number]

export type QuotedPassage = {
  start: number
  end: number
  quote: string
}

export type CritiqueGap = {
  gapId: string
  section: string
  reason: string
  passage: QuotedPassage | null
}

export type CritiqueContention = {
  contentionId: string
  mark: ContentionMark
  reason: string
  passage: QuotedPassage
}

export type CritiqueSuggestion = {
  suggestionId: string
  section: string
  text: string
  status: SuggestionStatus
  passage: QuotedPassage | null
  missingSection: string | null
}

export type CritiqueRepetition = {
  repetitionId: string
  quote: string
  count: number
  passages: QuotedPassage[]
}

export type CritiqueInconsistency = {
  inconsistencyId: string
  kind: "date" | "amount"
  values: string[]
  passages: QuotedPassage[]
}

export type StyleObservation = {
  observationId: string
  text: string
}

export type CritiqueView = {
  critiqueId: string
  matterId: string
  kind: CritiqueKind
  draftId: string | null
  draftVersion: number | null
  documentTypeId: string
  classification: Classification
  sourceText: string
  appliedBody: string
  gaps: CritiqueGap[]
  contentions: CritiqueContention[]
  suggestions: CritiqueSuggestion[]
  repetitions: CritiqueRepetition[]
  inconsistencies: CritiqueInconsistency[]
  styleObservations: StyleObservation[]
  readiness: { verdict: ReadinessVerdict; reason: string }
  advisory: string
  createdAt: string | null
  updatedAt: string | null
}
