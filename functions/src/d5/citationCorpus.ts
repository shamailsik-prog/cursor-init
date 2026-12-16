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
import { isPublicCursor, PublicCorpusClient, PublicCorpusRejected, readPublicCorpusBase } from "./publicCorpusHttp"
import { decodeCursor, encodeCursor } from "../d1/pagination"
import { HttpError } from "../http/errors"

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
  landmarks(input: { q: string | null; reporter: CitationReporter | null; limit: number; cursor: string | null }): Promise<LandmarkPage>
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
    textCaution: "none",
    confidence: null,
    sourceTrust: null,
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

  async landmarks(_input: { q: string | null; reporter: CitationReporter | null; limit: number; cursor: string | null }): Promise<LandmarkPage> {
    return { source: this.source, items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  }
}

const EMPTY_PAGE_CAP = 50

function rejected(err: PublicCorpusRejected, citation: boolean): HttpError {
  if (err.status === 409) return new HttpError(409, "citation_ambiguous")
  if (err.status === 400) return new HttpError(400, "invalid_cursor")
  return new HttpError(400, citation ? "invalid_citation" : "invalid_query")
}

export class PublicCitationCorpus implements CitationCorpus {
  readonly source = "public_corpus" as const

  constructor(private readonly client: Pick<PublicCorpusClient, "search" | "landmarks" | "detail" | "openCitation">) {}

  async search(input: CitationSearch): Promise<CitationPage> {
    this.checkCursor(input.cursor)
    const page = await this.walk((cursor) => this.client.search(input.q, input.limit, cursor), input.reporter, input.limit, input.cursor, false)
    return { source: this.source, items: page.items, nextCursor: page.nextCursor }
  }

  async get(input: CitationLookup): Promise<CitationDetail | null> {
    if (input.id !== undefined) {
      if (!UUID.test(input.id)) return null
      return this.call(() => this.client.detail(input.id as string), false)
    }
    if (input.citation === undefined) return null
    if (input.citation.length > 200) throw new HttpError(400, "invalid_citation")
    return this.call(() => this.client.openCitation(input.citation as string), true)
  }

  async landmarks(input: { q: string | null; reporter: CitationReporter | null; limit: number; cursor: string | null }): Promise<LandmarkPage> {
    this.checkCursor(input.cursor)
    const page = await this.walk(
      (cursor) => this.client.landmarks(input.q, input.limit, cursor),
      input.reporter,
      input.limit,
      input.cursor,
      false
    )
    return { source: this.source, items: page.items, nextCursor: page.nextCursor, landmarkFlag: "available" }
  }

  private checkCursor(cursor: string | null): void {
    if (cursor !== null && !isPublicCursor(cursor)) decodeCursor(cursor)
  }

  private async call<T>(fn: () => Promise<T>, citation: boolean): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof PublicCorpusRejected) throw rejected(err, citation)
      throw err
    }
  }

  /** Walks past pages a reporter filter empties. A finished corpus returns no cursor. */
  private async walk(
    load: (cursor: string | null) => Promise<{ items: CitationHit[]; nextCursor: string | null }>,
    reporter: CitationReporter | null,
    limit: number,
    cursor: string | null,
    citation: boolean
  ): Promise<{ items: CitationHit[]; nextCursor: string | null }> {
    let page = await this.call(() => load(cursor), citation)
    let items = this.filter(page.items, reporter)
    let hops = 0
    while (items.length === 0 && page.nextCursor !== null && hops < EMPTY_PAGE_CAP) {
      hops += 1
      page = await this.call(() => load(page.nextCursor), citation)
      items = this.filter(page.items, reporter)
    }
    if (items.length === 0) return { items: [], nextCursor: hops >= EMPTY_PAGE_CAP ? page.nextCursor : null }
    return { items: items.slice(0, limit), nextCursor: page.nextCursor }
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
