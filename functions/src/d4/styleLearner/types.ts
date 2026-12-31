import type { Classification } from "@/platform/p1/types"

/** Aggregate style metrics only — no party names, facts or draft bodies. */
export type StyleLengthStats = {
  paragraphCount: number
  sentenceCount: number
  avgParagraphWords: number
  avgSentenceWords: number
  medianParagraphWords: number
  medianSentenceWords: number
}

export type StyleNumberingPattern = {
  /** Ordered labels observed, e.g. "1.", "1.1", "(a)", "I." */
  styles: string[]
  /** How often each style appeared across source drafts. */
  counts: Record<string, number>
}

export type StyleOpenClosePattern = {
  /** Normalised opening line shapes (placeholders for names/facts). */
  openings: string[]
  closings: string[]
}

export type StyleFeatureBundle = {
  headingOrder: string[]
  lengths: StyleLengthStats
  numbering: StyleNumberingPattern
  openClose: StyleOpenClosePattern
  /** Masked excerpt from one corpus line for UI preview only. */
  sampleExcerpt: string | null
}

export type StyleProfileStatus = "draft" | "approved"

export type StyleProfileScope = "firm" | "partner"

export type StyleProfileView = {
  profileId: string
  firmId: string
  scope: StyleProfileScope
  partnerUserId: string | null
  classification: Classification
  status: StyleProfileStatus
  version: number
  sourceDraftCount: number
  features: StyleFeatureBundle
  partnerRating: number | null
  approvedBy: string | null
  approvedAt: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type DraftStyleFeedbackView = {
  feedbackId: string
  draftId: string
  matterId: string
  profileId: string
  rating: number | null
  tags: string[]
  note: string | null
  classification: Classification
  createdBy: string
  createdAt: string | null
}