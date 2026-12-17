import type { Classification } from "@/platform/p1/types"
import type { DraftView } from "../drafts"
import type { GateStatus } from "../types"
import type { DraftFamilyId } from "./families"

/** P1 system-policy purpose: continuous prose, never the committee JSON contract. */
export const GHOST_WRITER_PURPOSE = "ghost-writer"

/** A case-law pin the drafter selected: the citation as reported, and a locator (page, paragraph, or pin-cite). */
export type CitationPin = { citation: string; locator: string; verified?: boolean }

/** A statute pin already stored on the matter (`statute_pins`). */
export type StatutePinSource = {
  pinId: string
  sectionId: string
  statuteId: string
  sectionNumber: string
  locator: string
  asAt: string | null
  instrument: string | null
  orderNumber: string | null
  ruleNumbers: string[]
  classification: Classification
}

export type VaultSource = {
  documentId: string
  title: string
  filename: string
  classification: Classification
  excerpt: string
}

export type MatterFacts = {
  matterId: string
  title: string
  parties: string[]
  extra: string
}

export type GenerationSources = {
  facts: MatterFacts
  vault: VaultSource[]
  statutePins: StatutePinSource[]
  citationPins: CitationPin[]
}

export type GenerationMode = "template" | "provider"

export type GenerationProvenance = {
  origin: "ai"
  mode: GenerationMode
  model: string | null
  provider: string | null
  familyId: DraftFamilyId
  documentTypeId: string
  usageLogId: string | null
  inputs: {
    includeFacts: boolean
    documentIds: string[]
    statutePinIds: string[]
    citationPins: CitationPin[]
  }
  sources: {
    factsTitle: string
    vaultDocumentIds: string[]
    statutePinIds: string[]
    citationPins: CitationPin[]
  }
  gateStatus: GateStatus
  requiresHumanReview: true
  generatedAt: string
}

export type GenerateDraftResult = {
  draft: DraftView
  version: number
  body: string
  title: string
  origin: "ai"
  requiresHumanReview: true
  neverAutoFiled: true
  provenance: GenerationProvenance
  gateStatus: GateStatus
}

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"
export const HUMAN_REVIEW_BANNER =
  "AI-generated. Human review is required before export or filing. This draft is not filed and is not sent anywhere."
