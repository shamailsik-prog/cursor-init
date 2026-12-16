/**
 * Module 21 corpus port. One source per request: the published corpus_service
 * reader when SIKANDER_CORPUS_PUBLIC_BASE_URL is set, otherwise PgResearchCorpus
 * when the Annex A research reader is configured. The two are not merged.
 * Neither configured is corpus_unavailable, not an empty list.
 * The test seam is refused in production. It is the only place a synthetic row
 * with a non-public label can appear, because the research views are public
 * and the published reader has no classification column.
 */
import { readCorpusReaderConfig } from "../d4/corpusReaderConfig"
import { PgResearchCorpus, type ResearchCitationOpen, type ResearchCitationRow } from "@/platform/corpus/pgResearchCorpus"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import {
  citationMatchesReporter,
  partsFromCitation,
  type CitationDetail,
  type CitationHit,
  type CitationPage,
  type CitationReporter,
  type CitationSource,
  type CitationTreatment,
  type LandmarkPage,
} from "@/platform/library/citationView"
import { isPublicCursor, PublicCorpusClient, readPublicCorpusBase } from "./publicCorpusHttp"
import { decodeCursor, encodeCursor } from "../d1/pagination"

export type CitationSearch = {
  q: string
  reporter: CitationReporter | null
  limit: number
  cursor: string | null
}

export type CitationLookup = { id?: string; citation?: string }

export interface CitationCorpus {
  readonly source: CitationSource
  search(input: CitationSearch): Promise<CitationPage>
  get(input: CitationLookup): Promise<CitationDetail | null>
  landmarks(input: { q: string | null; limit: number; cursor: string | null }): Promise<LandmarkPage>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let testCorpus: CitationCorpus | null = null
let memoKey = ""
let memo: CitationCorpus | null = null
let researchPool: PgResearchCorpus | null = null

export function setCitationCorpusForTests(corpus: CitationCorpus | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("citation_corpus_test_seam")
  testCorpus = corpus
}

export async function resetCitationCorpusForTests(): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("citation_corpus_test_seam")
  testCorpus = null
  memo = null
  memoKey = ""
  const pool = researchPool
  researchPool = null
  if (pool) await pool.end()
}

function viewerTreatment(row: ResearchCitationOpen): CitationTreatment {
  if (row.treatment === "OVERRULED") return "OVERRULED"
  if (row.pending) return "PENDING"
  if (row.treatment === "VERIFIED") return "OK"
  return "UNVERIFIED"
}

function researchHit(row: ResearchCitationRow): CitationHit {
  const parts = partsFromCitation(row.citation)
  return {
    id: row.id,
    citation: row.citation,
    caseTitle: row.caseTitle,
    court: parts.court,
    year: parts.year,
    reporter: parts.reporter,
    benchType: row.benchType,
    isLandmark: null,
    isOverruled: null,
    classification: "public",
  }
}

function researchDetail(row: ResearchCitationOpen): CitationDetail {
  const hit = researchHit(row)
  const treatment = viewerTreatment(row)
  return {
    ...hit,
    isOverruled: treatment === "OVERRULED" ? true : treatment === "PENDING" ? false : hit.isOverruled,
    decisionDate: null,
    headnotes: null,
    fullText: null,
    summary: null,
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: row.aliases,
    treatment,
    overruledBy: null,
    source: "research_reader",
    textAvailable: false,
    citingAvailable: false,
    statutesAvailable: false,
  }
}

class ResearchCitationCorpus implements CitationCorpus {
  readonly source = "research_reader" as const

  constructor(private readonly reader: PgResearchCorpus) {}

  async search(input: CitationSearch): Promise<CitationPage> {
    const after = input.cursor === null ? null : decodeCursor(input.cursor).sortKey
    const rows = await this.reader.searchCitations({
      literal: input.q,
      reporter: input.reporter,
      after,
      limit: input.limit,
    })
    const page = rows.slice(0, input.limit).map(researchHit)
    const last = page[page.length - 1]
    return {
      source: this.source,
      items: page,
      nextCursor: rows.length > input.limit && last ? encodeCursor(last.citation, last.id) : null,
    }
  }

  async get(input: CitationLookup): Promise<CitationDetail | null> {
    const row = await this.reader.openCitation(input)
    return row === null ? null : researchDetail(row)
  }

  async landmarks(_input: { q: string | null; limit: number; cursor: string | null }): Promise<LandmarkPage> {
    return { source: this.source, items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  }
}

class PublicCitationCorpus implements CitationCorpus {
  readonly source = "public_corpus" as const

  constructor(private readonly client: PublicCorpusClient) {}

  async search(input: CitationSearch): Promise<CitationPage> {
    if (input.cursor !== null && !isPublicCursor(input.cursor)) {
      decodeCursor(input.cursor)
    }
    let cursor = input.cursor
    let hops = 0
    let page = await this.client.search(input.q, input.limit, cursor)
    let items = this.filter(page.items, input.reporter)
    while (items.length === 0 && page.nextCursor !== null && hops < 3) {
      hops += 1
      cursor = page.nextCursor
      page = await this.client.search(input.q, input.limit, cursor)
      items = this.filter(page.items, input.reporter)
    }
    return { source: this.source, items: items.slice(0, input.limit), nextCursor: page.nextCursor }
  }

  async get(input: CitationLookup): Promise<CitationDetail | null> {
    if (input.id !== undefined) {
      if (!UUID.test(input.id)) return null
      return this.client.detail(input.id)
    }
    if (input.citation === undefined) return null
    let cursor: string | null = null
    for (let hop = 0; hop < 3; hop += 1) {
      const page = await this.client.search(input.citation, 20, cursor)
      const hit = page.items.find((item) => item.citation === input.citation)
      if (hit) return this.client.detail(hit.id)
      if (page.nextCursor === null) return null
      cursor = page.nextCursor
    }
    return null
  }

  async landmarks(input: { q: string | null; limit: number; cursor: string | null }): Promise<LandmarkPage> {
    if (input.cursor !== null && !isPublicCursor(input.cursor)) decodeCursor(input.cursor)
    const page = await this.client.landmarks(input.q, input.limit, input.cursor)
    return { source: this.source, items: page.items, nextCursor: page.nextCursor, landmarkFlag: "available" }
  }

  private filter(items: CitationHit[], reporter: CitationReporter | null): CitationHit[] {
    if (reporter === null) return items
    return items.filter((item) => citationMatchesReporter(item.citation, reporter))
  }
}

function configured(): CitationCorpus {
  const base = readPublicCorpusBase()
  if (base !== null) return new PublicCitationCorpus(new PublicCorpusClient(base))
  const research = readCorpusReaderConfig(process.env)
  if (!research.ok) throw new CorpusUnavailableError("not_configured")
  if (researchPool === null || memoKey !== research.config.key) {
    researchPool = new PgResearchCorpus(research.config)
    memoKey = research.config.key
  }
  return new ResearchCitationCorpus(researchPool)
}

export function activeCitationCorpus(): CitationCorpus {
  if (testCorpus) return testCorpus
  if (memo) return memo
  memo = configured()
  return memo
}
