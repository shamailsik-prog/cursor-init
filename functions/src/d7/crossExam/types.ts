/**
 * L11.3 Cross-Examination Question Builder — advisory, recomputed, never stored.
 * Grounded only in submitted witness statements, record documents/drafts, and
 * facts in issue entered by the lawyer. Never invents facts.
 */

import type { Classification } from "@/platform/p1/types"

export const SOURCE_KINDS = ["document", "draft"] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

export const FINDING_KINDS = ["contradiction", "omission", "admission"] as const
export type FindingKind = (typeof FINDING_KINDS)[number]

export const FACT_KINDS = ["date", "time", "place", "quantity"] as const
export type FactKind = (typeof FACT_KINDS)[number]

export type SourceRef = {
  kind: SourceKind
  id: string
  page: number | null
  pageConfirmed: boolean
}

export type WitnessInput = {
  witnessId: string
  name: string
  statements: SourceRef[]
  record: SourceRef[]
}

export type LineQuote = {
  line: number
  text: string
}

export type LoadedSource = {
  kind: SourceKind
  id: string
  title: string
  classification: Classification
  unread: boolean
  unreadReason: string | null
  lines: LineQuote[]
  page: number | null
  pageConfirmed: boolean
  vaultHref: string
}

export type ExtractedFact = {
  kind: FactKind
  value: string
  line: number
  quote: string
  sourceKind: SourceKind
  sourceId: string
  sourceTitle: string
  page: number | null
  pageConfirmed: boolean
  /** Numeric dates such as 12/01/2024 that could be DMY or MDY. Not used as contradictions. */
  ambiguous?: boolean
}

export type Finding = {
  findingId: string
  kind: FindingKind
  factKind: FactKind | "issue"
  candidateForReview: true
  witnessQuote: LineQuote | null
  recordQuote: LineQuote | null
  witnessSource: { kind: SourceKind; id: string; title: string; page: number | null; pageConfirmed: boolean } | null
  recordSource: { kind: SourceKind; id: string; title: string; page: number | null; pageConfirmed: boolean } | null
  factInIssue: string | null
  note: string
}

export type CrossQuestion = {
  questionId: string
  witnessId: string
  witnessName: string
  point: string
  sequence: number
  question: string
  answerSought: string
  quote: string
  sourceKind: SourceKind
  sourceId: string
  sourceTitle: string
  line: number
  page: number | null
  findingKind: FindingKind
  findingId: string
  candidateForReview: true
  risky: boolean
  openEnded: boolean
  dismissed: boolean
  lawNote: string | null
}

export type UnreadReport = {
  kind: SourceKind
  id: string
  title: string
  reason: string
}

export type WitnessResult = {
  witnessId: string
  name: string
  findings: Finding[]
  questions: CrossQuestion[]
  unread: UnreadReport[]
}

export type CrossExamResult = {
  matterId: string
  classification: Classification
  stored: false
  filed: false
  transmitted: false
  advisory: true
  path: "deterministic"
  witnesses: WitnessResult[]
  questions: CrossQuestion[]
  unread: UnreadReport[]
}
