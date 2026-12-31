/**
 * Module 16 Knowledge Injection (Drafting DNA). Spec §16.
 * Partner-supplied sources only. No URL fetch (OR-4). No embeddings.
 */
import type { Classification } from "@/platform/p1/types"

export const KNOWLEDGE_SOURCES = "knowledge_sources"
export const KNOWLEDGE_CHUNKS = "knowledge_chunks"
export const KNOWLEDGE_TERMS = "knowledge_terms"

export const SOURCE_KINDS = ["paste", "docx", "draft"] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]
/** Stored kinds that skip the live-draft fold. Absent, empty, or unknown fails closed. */
export const NON_DRAFT_SOURCE_KINDS = ["paste", "docx"] as const

export const SOURCE_TYPES = ["drafting_dna", "treatise", "notes", "precedent", "draft"] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

/** Firm-wide is an explicit stored value. Missing or unknown scope fails closed. */
export const KNOWLEDGE_SCOPES = ["firm", "matter"] as const
export type KnowledgeScope = (typeof KNOWLEDGE_SCOPES)[number]

export const INJECTION_STATUSES = ["indexing", "ready", "failed"] as const
export type InjectionStatus = (typeof INJECTION_STATUSES)[number]

export const HIT_PROVENANCE = "user_supplied" as const
export const HIT_VERIFICATION = "UNVERIFIED" as const

export const CHUNK_CHARS = 700
export const CHUNK_OVERLAP = 80
export const MAX_CHUNKS = 48
export const MAX_SOURCE_CHARS = 100_000
export const MAX_KEYWORDS = 32
export const MAX_TERM_CHUNKS = 200
export const MAX_QUERY_CHARS = 200
export const MAX_QUERY_TERMS = 8
export const MAX_SEARCH_HITS = 20
export const EXCERPT_CHARS = 240
export const MIN_TOKEN = 3

export type KnowledgeSourceRow = {
  firmId: string
  title: string
  kind: SourceKind
  sourceType: SourceType
  classification: Classification
  scope: KnowledgeScope
  matterId: string | null
  draftId: string | null
  moduleName: string | null
  plainText: string
  chunkIds: string[]
  chunkCount: number
  status: InjectionStatus
  error: string | null
  createdBy: string
  updatedBy: string
  createdAt: unknown
  updatedAt: unknown
}

export type KnowledgeChunkRow = {
  firmId: string
  sourceId: string
  chunkIndex: number
  text: string
  keywords: string[]
  classification: Classification
  scope: KnowledgeScope
  matterId: string | null
  sourceType: SourceType
  title: string
}

export type KnowledgeTermRow = {
  firmId: string
  term: string
  chunkIds: string[]
}

export type KnowledgeSourceView = {
  sourceId: string
  title: string
  kind: SourceKind
  sourceType: SourceType
  classification: Classification
  scope: KnowledgeScope
  matterId: string | null
  draftId: string | null
  moduleName: string | null
  chunkCount: number
  status: InjectionStatus
  error: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type KnowledgeStatusView = KnowledgeSourceView

export type KnowledgeHit = {
  sourceId: string
  chunkId: string
  title: string
  excerpt: string
  score: number
  classification: Classification
  sourceType: SourceType
  matterId: string | null
  provenance: typeof HIT_PROVENANCE
  verification: typeof HIT_VERIFICATION
}
