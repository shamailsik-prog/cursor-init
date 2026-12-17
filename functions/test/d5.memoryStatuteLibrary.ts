import { versionUsable } from "../src/d5/asAt"
import type { SearchHit, SectionRecord, StatuteLibrary, StatuteLibraryPage, StatuteSummary } from "../src/d5/types"

/** Test-only in-memory corpus. Production never loads this module. */
export class MemoryStatuteLibrary implements StatuteLibrary {
  constructor(
    private readonly statutes: StatuteSummary[],
    private readonly sections: SectionRecord[]
  ) {}

  async listStatutes(q: {
    jurisdiction?: string
    q?: string
    limit: number
    after?: { name: string; id: string }
  }): Promise<StatuteLibraryPage<StatuteSummary>> {
    let rows = this.statutes.slice()
    if (q.jurisdiction) rows = rows.filter((s) => s.jurisdiction === q.jurisdiction)
    if (q.q) {
      const needle = q.q.toLowerCase()
      rows = rows.filter((s) => s.name.toLowerCase().includes(needle) || (s.shortName ?? "").toLowerCase().includes(needle))
    }
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    if (q.after) {
      rows = rows.filter((s) => s.name > q.after!.name || (s.name === q.after!.name && s.id > q.after!.id))
    }
    const page = rows.slice(0, q.limit)
    const last = page[page.length - 1]
    const more = rows.length > q.limit && last
    return {
      items: page,
      nextCursor: more ? Buffer.from(JSON.stringify({ sortKey: last.name, id: last.id }), "utf8").toString("base64url") : null,
    }
  }

  async getStatute(statuteId: string): Promise<{ statute: StatuteSummary; sections: Array<Omit<SectionRecord, "versions" | "statute">> } | null> {
    const statute = this.statutes.find((s) => s.id === statuteId)
    if (!statute) return null
    return {
      statute,
      sections: this.sections
        .filter((s) => s.statute.id === statuteId)
        .map((s) => ({
          sectionId: s.sectionId,
          sectionNumber: s.sectionNumber,
          chapter: s.chapter,
          currentTitle: s.currentTitle,
        })),
    }
  }

  async getSection(sectionId: string): Promise<SectionRecord | null> {
    return this.sections.find((s) => s.sectionId === sectionId) ?? null
  }

  async search(q: { act?: string; section?: string; q?: string; jurisdiction?: string; limit: number }): Promise<SearchHit[]> {
    const hits: SearchHit[] = []
    const inJurisdiction = (statute: StatuteSummary) => !q.jurisdiction || statute.jurisdiction === q.jurisdiction
    if (q.act) {
      const needle = q.act.toLowerCase()
      for (const statute of this.statutes) {
        if (!inJurisdiction(statute)) continue
        if (statute.name.toLowerCase().includes(needle) || (statute.shortName ?? "").toLowerCase().includes(needle)) {
          hits.push({ statute, sectionId: "", sectionNumber: "", chapter: null, currentTitle: null, match: "act" })
        }
      }
    }
    if (q.section) {
      const needle = q.section.toLowerCase()
      for (const section of this.sections) {
        if (!inJurisdiction(section.statute)) continue
        if (section.sectionNumber.toLowerCase().includes(needle) || (section.currentTitle ?? "").toLowerCase().includes(needle)) {
          hits.push({
            statute: section.statute,
            sectionId: section.sectionId,
            sectionNumber: section.sectionNumber,
            chapter: section.chapter,
            currentTitle: section.currentTitle,
            match: "section",
          })
        }
      }
    }
    if (q.q) {
      const needle = q.q.toLowerCase()
      for (const section of this.sections) {
        if (!inJurisdiction(section.statute)) continue
        if ((section.currentTitle ?? "").toLowerCase().includes(needle)) {
          hits.push({
            statute: section.statute,
            sectionId: section.sectionId,
            sectionNumber: section.sectionNumber,
            chapter: section.chapter,
            currentTitle: section.currentTitle,
            match: "title",
          })
        } else if (section.versions.some((v) => versionUsable(v.versionConfidence) && v.text.toLowerCase().includes(needle))) {
          hits.push({
            statute: section.statute,
            sectionId: section.sectionId,
            sectionNumber: section.sectionNumber,
            chapter: section.chapter,
            currentTitle: section.currentTitle,
            match: "text",
          })
        }
      }
    }
    return hits.slice(0, q.limit)
  }
}

export const SYNTHETIC_STATUTE: StatuteSummary = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Synthetic Penal Code 2099",
  shortName: "SPC 2099",
  yearEnacted: 2099,
  jurisdiction: "Federal",
  status: "in_force",
}

export const SYNTHETIC_SECTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

export const SYNTHETIC_V1_TEXT = "SYNTHETIC 2015-era text of s.489-F (test fixture, not an official extract)."
export const SYNTHETIC_V2_TEXT = "SYNTHETIC 2018-amended text of s.489-F (test fixture, not an official extract)."

export function syntheticLibrary(): MemoryStatuteLibrary {
  const section: SectionRecord = {
    sectionId: SYNTHETIC_SECTION_ID,
    sectionNumber: "489-F",
    chapter: "Part VI, Chapter XVII",
    currentTitle: "Synthetic dishonestly issuing a cheque",
    statute: SYNTHETIC_STATUTE,
    versions: [
      {
        versionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        versionNo: 1,
        effectiveFrom: "2010-01-01",
        effectiveTo: "2018-06-30",
        title: "Synthetic s.489-F as enacted",
        text: SYNTHETIC_V1_TEXT,
        versionConfidence: 0.9,
        amendingInstrument: {
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          type: "Act",
          number: "1",
          date: "2010-01-01",
          title: "Synthetic enactment 2099",
          gazetteRef: null,
        },
      },
      {
        versionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        versionNo: 2,
        effectiveFrom: "2018-06-30",
        effectiveTo: null,
        title: "Synthetic s.489-F as amended",
        text: SYNTHETIC_V2_TEXT,
        versionConfidence: 0.9,
        amendingInstrument: {
          id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          type: "Act",
          number: "20",
          date: "2018-06-30",
          title: "Synthetic 2018 amendment",
          gazetteRef: "Gaz-2099-1",
        },
      },
    ],
  }
  return new MemoryStatuteLibrary([SYNTHETIC_STATUTE], [section])
}
