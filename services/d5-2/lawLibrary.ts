import type { Classification } from "@/platform/p1/types"
import { classificationRank, isClassification } from "@/platform/p1/types"
import { PublicError } from "@/platform/http/publicError"
import type { SpineStore } from "@/platform/spine/store"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"

/**
 * Module 34 — Law Library Viewer (D5-2). Browse promoted statutes from the corpus reader and list judgments
 * that cite or interpret a section, respecting the caller's clearance for judgment classification labels.
 */

export const LIBRARY_DEFAULT_LIMIT = 25
export const LIBRARY_MAX_LIMIT = 100
export const LIBRARY_QUERY_MAX = 200

export type LibrarySectionItem = {
  sectionId: string
  statuteId: string
  sectionNumber: string
  title: string | null
  actName: string
  shortName: string | null
  jurisdiction: string
  subject: string
  statuteHref: string
}

export type LibraryBrowseFacets = {
  jurisdictions: string[]
  subjects: string[]
  acts: Array<{ id: string; name: string; jurisdiction: string }>
}

export type LibraryBrowseResult = {
  facets: LibraryBrowseFacets
  items: LibrarySectionItem[]
  nextCursor: string | null
}

export type LibraryBrowseQuery = {
  jurisdiction?: string
  actId?: string
  subject?: string
  q?: string
  limit?: number
  cursor?: string
}

export type RelatedJudgmentItem = {
  judgmentId: string
  caseTitle: string
  primaryCitation: string | null
  courtLabel: string | null
  decisionYear: number | null
  classification: Classification
  citationHref: string
}

export type RelatedJudgmentsQuery = {
  sectionId: string
  courtId?: string
  year?: number
  q?: string
  limit?: number
  cursor?: string
}

export type RelatedJudgmentsResult = {
  sectionId: string
  statuteHref: string
  items: RelatedJudgmentItem[]
  nextCursor: string | null
}

export type LawLibrarySource = {
  browse(query: LibraryBrowseQuery, clearance: Classification): Promise<LibraryBrowseResult>
  relatedJudgments(query: RelatedJudgmentsQuery, clearance: Classification): Promise<RelatedJudgmentsResult>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function parseLimit(limit: unknown): number {
  if (limit === undefined || limit === "") return LIBRARY_DEFAULT_LIMIT
  const n = typeof limit === "number" ? limit : Number(limit)
  if (!Number.isSafeInteger(n) || n < 1 || n > LIBRARY_MAX_LIMIT) {
    throw new PublicError(`library limit must be an integer from 1 to ${LIBRARY_MAX_LIMIT}`)
  }
  return n
}

function parseOptionalFilter(value: unknown, max: number): string | undefined {
  if (value === undefined || value === "") return undefined
  if (typeof value !== "string" || value.length > max) throw new PublicError("invalid_query")
  return value
}

function parseYear(year: unknown): number | undefined {
  if (year === undefined || year === "") return undefined
  if (typeof year === "string" && year !== "") {
    const n = Number(year)
    if (!Number.isSafeInteger(n)) throw new PublicError("invalid_query")
    return parseYear(n)
  }
  if (typeof year !== "number" || !Number.isSafeInteger(year) || year < 1800 || year > 2200) {
    throw new PublicError("invalid_query")
  }
  return year
}

function parseCorpusId(id: unknown, code: string): string {
  if (typeof id !== "string" || id.length < 1 || id.length > 200) throw new PublicError(code)
  if (UUID.test(id)) return id
  if (!/^[a-z0-9][a-z0-9._/-]*$/i.test(id)) throw new PublicError(code)
  return id
}

function parseSectionId(sectionId: unknown): string {
  return parseCorpusId(sectionId, "invalid_section_id")
}

export function parseBrowseQuery(data: Record<string, unknown>): LibraryBrowseQuery {
  return {
    jurisdiction: parseOptionalFilter(data.jurisdiction, 80),
    actId: data.actId === undefined || data.actId === "" ? undefined : parseCorpusId(data.actId, "invalid_act_id"),
    subject: parseOptionalFilter(data.subject, 100),
    q: parseOptionalFilter(data.q, LIBRARY_QUERY_MAX),
    limit: parseLimit(data.limit),
    cursor: parseOptionalFilter(data.cursor, 200),
  }
}

export function parseRelatedQuery(data: Record<string, unknown>): RelatedJudgmentsQuery {
  const sectionId = parseSectionId(data.sectionId)
  return {
    sectionId,
    courtId: parseOptionalFilter(data.courtId, 80),
    year: parseYear(data.year),
    q: parseOptionalFilter(data.q, LIBRARY_QUERY_MAX),
    limit: parseLimit(data.limit),
    cursor: parseOptionalFilter(data.cursor, 200),
  }
}

export function clearanceMaxRank(clearance: unknown): number {
  if (!isClassification(clearance)) throw new PublicError("caller clearance invalid")
  return classificationRank(clearance)
}

export function judgmentVisible(classification: unknown, maxRank: number): boolean {
  if (!isClassification(classification)) return false
  return classificationRank(classification) <= maxRank
}

export function statuteHref(sectionId: string): string {
  return `/library/statutes/${sectionId}`
}

export function citationHref(judgmentId: string): string {
  return `/library/citations/${judgmentId}`
}

/** Test and local development: section → judgment ids seeded through registerLawLibraryLinks. */
const sectionJudgmentLinks = new WeakMap<SpineStore, Map<string, Set<string>>>()

export function registerLawLibraryLinks(store: SpineStore, links: readonly { sectionId: string; judgmentId: string }[]): void {
  let map = sectionJudgmentLinks.get(store)
  if (!map) {
    map = new Map()
    sectionJudgmentLinks.set(store, map)
  }
  for (const { sectionId, judgmentId } of links) {
    let set = map.get(sectionId)
    if (!set) {
      set = new Set()
      map.set(sectionId, set)
    }
    set.add(judgmentId)
  }
}

function subjectOf(actName: string, shortName: string | null): string {
  const base = (shortName ?? actName).trim()
  const first = base.split(/\s+/)[0] ?? base
  return first.replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "general"
}

function memorySections(store: SpineStore): LibrarySectionItem[] {
  const bySection = new Map<string, LibrarySectionItem>()
  for (const row of store.sectionVersions) {
    const sectionId = row.sectionId
    if (bySection.has(sectionId)) continue
    const slash = sectionId.indexOf("/")
    const actSlug = slash > 0 ? sectionId.slice(0, slash) : sectionId
    const sectionNumber = slash > 0 ? sectionId.slice(slash + 1) : sectionId
    const actName = actSlug.replace(/-/g, " ")
    const jurisdiction = actSlug.includes("sindh") ? "Sindh" : actSlug.includes("federal") ? "Federal" : "Federal"
    bySection.set(sectionId, {
      sectionId,
      statuteId: actSlug,
      sectionNumber,
      title: row.text.slice(0, 120),
      actName,
      shortName: null,
      jurisdiction,
      subject: subjectOf(actName, null),
      statuteHref: statuteHref(sectionId),
    })
  }
  return [...bySection.values()].sort((a, b) =>
    `${a.jurisdiction}\0${a.actName}\0${a.sectionNumber}`.localeCompare(`${b.jurisdiction}\0${b.actName}\0${b.sectionNumber}`)
  )
}

export function memoryLawLibrarySource(store: SpineStore): LawLibrarySource {
  return {
    async browse(query, clearance) {
      const maxRank = clearanceMaxRank(clearance)
      void maxRank
      const limit = query.limit ?? LIBRARY_DEFAULT_LIMIT
      let rows = memorySections(store)
      if (query.jurisdiction) rows = rows.filter((r) => r.jurisdiction.toLowerCase() === query.jurisdiction!.toLowerCase())
      if (query.actId) rows = rows.filter((r) => r.statuteId === query.actId || r.sectionId.startsWith(query.actId!))
      if (query.subject) {
        const s = query.subject.toLowerCase()
        rows = rows.filter((r) => r.subject.includes(s) || r.actName.toLowerCase().includes(s))
      }
      if (query.q) {
        const q = query.q.toLowerCase()
        rows = rows.filter(
          (r) =>
            r.sectionNumber.toLowerCase().includes(q) ||
            r.actName.toLowerCase().includes(q) ||
            (r.title?.toLowerCase().includes(q) ?? false)
        )
      }
      const after = query.cursor
      if (after) {
        const idx = rows.findIndex((r) => r.sectionId === after)
        rows = idx >= 0 ? rows.slice(idx + 1) : rows
      }
      const page = rows.slice(0, limit)
      const jurisdictions = [...new Set(memorySections(store).map((r) => r.jurisdiction))].sort()
      const subjects = [...new Set(memorySections(store).map((r) => r.subject))].sort()
      const acts = [...new Map(memorySections(store).map((r) => [r.statuteId, { id: r.statuteId, name: r.actName, jurisdiction: r.jurisdiction }])).values()]
      return {
        facets: { jurisdictions, subjects, acts },
        items: page,
        nextCursor: rows.length > limit && page.length > 0 ? page[page.length - 1]!.sectionId : null,
      }
    },
    async relatedJudgments(query, clearance) {
      const maxRank = clearanceMaxRank(clearance)
      const limit = query.limit ?? LIBRARY_DEFAULT_LIMIT
      const linkMap = sectionJudgmentLinks.get(store) ?? new Map()
      const linked = [...(linkMap.get(query.sectionId) ?? [])]
      let items: RelatedJudgmentItem[] = []
      for (const judgmentId of linked) {
        const j = store.judgments.get(judgmentId)
        if (!j) continue
        const classification: Classification = "public"
        if (!judgmentVisible(classification, maxRank)) continue
        items.push({
          judgmentId: j.id,
          caseTitle: j.title,
          primaryCitation: j.citation ?? null,
          courtLabel: null,
          decisionYear: null,
          classification,
          citationHref: citationHref(j.id),
        })
      }
      if (query.q) {
        const q = query.q.toLowerCase()
        items = items.filter(
          (r) => r.caseTitle.toLowerCase().includes(q) || (r.primaryCitation?.toLowerCase().includes(q) ?? false)
        )
      }
      const after = query.cursor
      if (after) {
        const idx = items.findIndex((r) => r.judgmentId === after)
        items = idx >= 0 ? items.slice(idx + 1) : items
      }
      const page = items.slice(0, limit)
      return {
        sectionId: query.sectionId,
        statuteHref: statuteHref(query.sectionId),
        items: page,
        nextCursor: items.length > limit && page.length > 0 ? page[page.length - 1]!.judgmentId : null,
      }
    },
  }
}

export type { CorpusUnavailableError }