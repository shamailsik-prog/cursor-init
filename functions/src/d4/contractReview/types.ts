/**
 * Module 26 — Contract Review & Risk: shared types.
 *
 * Law points in a review are marked [REQUIRES VERIFICATION] unless they carry a
 * corpus citation. Suggested redlines are firm-template text only.
 */

import type { Classification } from "@/platform/p1/types"
import type { ClauseTypeId, ContractTypeId } from "../contractMaker/clauseLibrary"

export const REVIEW_VERIFICATION_LABEL = "[REQUIRES VERIFICATION]"

export const REVIEW_METHOD_BANNER =
  "This memorandum is a clause-by-clause review of a third-party instrument. It is not legal advice and not a substitute for counsel's judgment. Every proposition of Pakistani law is marked [REQUIRES VERIFICATION] unless a corpus citation is attached."

export type RiskFlagKind =
  | "missing_standard_clause"
  | "one_sided_indemnity"
  | "uncapped_liability"
  | "unusual_termination"
  | "governing_law_forum_mismatch"
  | "missing_stamp_duty_or_execution"
  | "auto_renewal"
  | "non_compete_scope"

export type RiskSeverity = "low" | "medium" | "high" | "critical"

export type ReviewSourceKind = "text" | "upload" | "vault" | "contract"

export type MappedClause = {
  index: number
  heading: string
  body: string
  excerpt: string
  clauseTypeId: ClauseTypeId | null
  mappingSource: "heading" | "body" | "unmapped"
}

export type LawPoint = {
  text: string
  /** Always true unless a corpus citation is attached. */
  requiresVerification: boolean
  citation: { source: "corpus"; locator: string } | null
}

export type RiskFlag = {
  id: string
  kind: RiskFlagKind
  severity: RiskSeverity
  clauseIndex: number | null
  clauseTypeId: ClauseTypeId | null
  excerpt: string
  rationale: string
  lawPoint: LawPoint
}

export type UnifiedHunk = {
  header: string
  lines: Array<{ kind: "eq" | "add" | "del"; text: string }>
}

export type SuggestedRedline = {
  flagId: string
  clauseTypeId: ClauseTypeId
  available: boolean
  reason: "firm_template" | "no_firm_template"
  templateId: string | null
  templateVersion: number | null
  currentExcerpt: string
  suggestedBody: string | null
  diff: UnifiedHunk[]
}

export type ReviewSource = {
  kind: ReviewSourceKind
  documentId: string | null
  contractId: string | null
  filename: string | null
  mimeType: string | null
  extraction: "plain_text" | "docx" | "ocr_text" | "pdf_runs" | "contract_body"
}

export type ReviewView = {
  reviewId: string
  matterId: string
  title: string
  contractTypeId: ContractTypeId | null
  classification: Classification
  currentVersion: number
  sourceSha256: string
  source: ReviewSource
  analysisSource: "rule_fallback" | "provider"
  createdBy: string
  createdAt: string | null
  updatedAt: string | null
}

export type ReviewRead = ReviewView & {
  sourceText: string
  clauses: MappedClause[]
  flags: RiskFlag[]
  redlines: SuggestedRedline[]
  memorandumBody: string
}

export type VersionDiff = {
  leftReviewId: string
  rightReviewId: string
  leftVersion: number
  rightVersion: number
  sourceDiff: UnifiedHunk[]
  clauseMapChanges: Array<{
    clauseTypeId: ClauseTypeId | null
    change: "added" | "removed" | "heading_changed"
    leftHeading: string | null
    rightHeading: string | null
  }>
  flagChanges: Array<{ kind: RiskFlagKind; change: "added" | "removed"; excerpt: string }>
}
