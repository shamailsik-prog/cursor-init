/**
 * Module 20 Compendium & Note (D5-1). Spec: Architecture Set v19
 * Part D Module 20 (1490–1504), L19.6/L19.10 exportNote (9558–9618, 9625),
 * L17.3 monotonic classification (6979–6980), L17.7 add-to-compendium (7142, 7162).
 *
 * A court-usable research report assembled from a Module 18 research note and
 * matter citation_pins. Download-only. Never filed or transmitted (OR-1..OR-3).
 */
import type { Classification } from "@/platform/p1/types"
import type { CitationTreatment } from "@/platform/library/citationView"
import type { CitationVerdict } from "@/services/d4-2/citationVerdict"

export const COMPENDIUMS = "compendiums"
export const COMPENDIUM_VERSIONS = "compendium_versions"

export const COMPENDIUM_FORMATS = ["pdf", "docx"] as const
export type CompendiumFormat = (typeof COMPENDIUM_FORMATS)[number]

/** Ordered authority row in the citation package (spec 1494, 1504). */
export type CompendiumAuthority = {
  order: number
  source: "research_note" | "citation_pin"
  corpusId: string | null
  citation: string
  court: string | null
  decisionDate: string | null
  treatment: CitationTreatment | CitationVerdict | string
  treatmentFlag: "overruled" | "doubted" | "unverified" | null
  locator: string
  /** Extract taken only from the connected corpus. Empty when the corpus has none. */
  extract: string | null
  classification: Classification
}

/** Written note assembled from the research note; never invented law. */
export type CompendiumNote = {
  proposition: string
  area: string | null
  forum: string | null
  asAtDate: string | null
  settledPosition: string | null
  split: string | null
  qualifications: string | null
  leadingAuthority: string | null
  statutes: Array<{ reference: string; asAtEdition: string | null; corpusId: string | null; line: string | null }>
  removed: Array<{ citation: string; reason: string | null; classification: Classification | null; corpusId: string | null }>
  limitations: string[]
}

export type CompendiumView = {
  compendiumId: string
  matterId: string
  noteId: string
  classification: Classification
  version: number
  authorities: CompendiumAuthority[]
  note: CompendiumNote
  filed: false
  transmitted: false
  createdBy: string
  createdAt: string | null
  updatedAt: string | null
}

export type CompendiumVersionView = {
  version: number
  author: string
  classification: Classification
  createdAt: string | null
  changedFields: string[]
}
