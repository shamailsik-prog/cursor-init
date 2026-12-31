/**
 * L3.5 Unreported Judgments — Manual Library.
 * Separate folder tagged source = unreported. Manual paste/DOCX only. No scrape, no URL fetch, no OCR, no P1.
 */
import type { Classification } from "@/platform/p1/types"

export const UNREPORTED_JUDGMENTS = "unreported_judgments"

export const UNREPORTED_SOURCE = "unreported" as const
export type UnreportedSource = typeof UNREPORTED_SOURCE

export const UNREPORTED_KINDS = ["paste", "docx"] as const
export type UnreportedKind = (typeof UNREPORTED_KINDS)[number]

export const UNREPORTED_SCOPES = ["firm", "matter"] as const
export type UnreportedScope = (typeof UNREPORTED_SCOPES)[number]

export const SOURCE_FILTERS = ["reported", "unreported", "both"] as const
export type SourceFilter = (typeof SOURCE_FILTERS)[number]

export const EXPORT_FORMATS = ["pdf", "docx"] as const
export type UnreportedExportFormat = (typeof EXPORT_FORMATS)[number]

export const MAX_JUDGMENT_CHARS = 100_000
export const MAX_TITLE_CHARS = 200
export const MAX_PARTY_CHARS = 200
export const MAX_PARTIES = 8
export const MAX_FIELD_CHARS = 200
export const MAX_QUERY_CHARS = 200
export const MAX_QUERY_TERMS = 8
export const MAX_SEARCH_HITS = 20
export const EXCERPT_CHARS = 240
export const MAX_KEYWORDS = 32

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"

export type JudgmentMeta = {
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  coram: string | null
}

export type UnreportedJudgmentRow = {
  firmId: string
  source: UnreportedSource
  kind: UnreportedKind
  scope: UnreportedScope
  matterId: string | null
  classification: Classification
  title: string
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  coram: string | null
  plainText: string
  textHash: string
  keywords: string[]
  createdBy: string
  updatedBy: string
  createdAt: unknown
  updatedAt: unknown
}

export type UnreportedJudgmentView = {
  judgmentId: string
  source: UnreportedSource
  kind: UnreportedKind
  scope: UnreportedScope
  matterId: string | null
  classification: Classification
  title: string
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  coram: string | null
  text: string
  createdAt: string | null
  updatedAt: string | null
}

export type UnreportedHit = {
  judgmentId: string
  source: UnreportedSource
  title: string
  excerpt: string
  classification: Classification
  matterId: string | null
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  score: number
}

export type ReportedHit = {
  source: "reported"
  id: string
  citation: string
  caseTitle: string
  excerpt: string
}

export type SearchWithSourceFilterView = {
  filter: SourceFilter
  unreported: UnreportedHit[]
  reported: ReportedHit[]
  reportedUnavailable: string | null
  nextCursor: string | null
  truncated: boolean
  hint: string | null
}
