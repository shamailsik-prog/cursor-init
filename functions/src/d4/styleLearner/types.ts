import type { Classification } from "@/platform/p1/types"
import type { ClosingSlot, NumberingStyle, OpeningSlot } from "./vocabulary"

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
  styles: NumberingStyle[]
  counts: Partial<Record<NumberingStyle, number>>
}

export type StyleOpenClosePattern = {
  openingSlots: OpeningSlot[]
  closingSlots: ClosingSlot[]
}

export type StyleFeatureBundle = {
  /** Closed heading slot ids only (known slots or `h_<hash>`). */
  headingOrder: string[]
  lengths: StyleLengthStats
  numbering: StyleNumberingPattern
  openClose: StyleOpenClosePattern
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
  preferOpeningSlot: OpeningSlot | null
  preferClosingSlot: ClosingSlot | null
  classification: Classification
  createdBy: string
  createdAt: string | null
}