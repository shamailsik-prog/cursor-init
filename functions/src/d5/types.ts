import type { StatuteNode } from "./statuteTree"

export type { StatuteNode }

export type StatuteSummary = {
  id: string
  name: string
  shortName: string | null
  yearEnacted: number | null
  jurisdiction: string
  status: string | null
}

export type InstrumentSummary = {
  id: string
  type: string | null
  number: string | null
  date: string | null
  title: string | null
  gazetteRef: string | null
}

export type SectionVersion = {
  versionId: string
  versionNo: number
  effectiveFrom: string
  effectiveTo: string | null
  title: string | null
  text: string
  versionConfidence: number | null
  amendingInstrument: InstrumentSummary | null
}

export type SectionVersionMeta = Omit<SectionVersion, "text">

export type SectionRecord = {
  sectionId: string
  sectionNumber: string
  chapter: string | null
  currentTitle: string | null
  statute: StatuteSummary
  versions: SectionVersion[]
}

export type SearchHit = {
  statute: StatuteSummary
  sectionId: string
  sectionNumber: string
  chapter: string | null
  currentTitle: string | null
  match: "act" | "section" | "title" | "text"
}

export type SectionView =
  | {
      status: "ok"
      current: boolean
      asAt: string | null
      sectionId: string
      sectionNumber: string
      chapter: string | null
      currentTitle: string | null
      statute: StatuteSummary
      version: SectionVersion
      versions: SectionVersionMeta[]
    }
  | {
      status: "missing"
      reason: "no_version_for_date" | "no_history" | "unusable_confidence" | "inconsistent_history"
      asAt: string | null
      sectionId: string
      sectionNumber: string
      chapter: string | null
      currentTitle: string | null
      statute: StatuteSummary
      versions: SectionVersionMeta[]
    }

export type StatuteLibraryPage<T> = { items: T[]; nextCursor: string | null }

export type StatuteLibrary = {
  listStatutes(q: {
    jurisdiction?: string
    q?: string
    limit: number
    after?: { name: string; id: string }
  }): Promise<StatuteLibraryPage<StatuteSummary>>
  getStatute(statuteId: string): Promise<{ statute: StatuteSummary; sections: Array<Omit<SectionRecord, "versions" | "statute">> } | null>
  getSection(sectionId: string): Promise<SectionRecord | null>
  search(q: { act?: string; section?: string; q?: string; jurisdiction?: string; limit: number }): Promise<SearchHit[]>
}

export const STATUTE_PINS = "statute_pins"
