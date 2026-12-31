import type { Classification } from "@/platform/p1/types"

export const ARTIFACT_TYPES = ["research_note", "argument_set", "compendium", "draft"] as const
export type ArtifactType = (typeof ARTIFACT_TYPES)[number]

export const SEARCH_MODE = "keyword" as const

export const MAX_QUERY_CHARS = 400
export const MAX_QUERY_TERMS = 12
export const MAX_HITS = 40
export const MAX_EXCERPT_CHARS = 480
export const SCAN_PAGE = 60
export const MAX_SCAN_DOCS = 180
export const MAX_SOURCE_MATTERS = 24

export const REVIEW_BANNER =
  "Masked excerpt for internal reuse only. A qualified lawyer must review before reuse in another client's matter."

export type InternalHit = {
  artifactType: ArtifactType
  artifactId: string
  matterId: string
  title: string
  excerpt: string
  score: number
  classification: Classification
  sourceMatterId: string
  version: number | null
}

export type SimilarMatter = {
  matterId: string
  score: number
  matchedTerms: string[]
  artifactCount: number
}

export type ReuseResult = {
  artifactType: ArtifactType
  artifactId: string
  sourceMatterId: string
  targetMatterId: string
  matterIds: string[]
  classification: Classification
  maskedText: string
  reviewRequired: true
  lawyerReviewBanner: string
  format: "text" | "txt_download"
  bytesBase64?: string
  filename?: string
}