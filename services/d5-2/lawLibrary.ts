import type { Classification } from "@/platform/p1/types"
import { CLASSIFICATION_RANKS, classificationRank, isClassification } from "@/platform/p1/types"
import { PublicError } from "@/platform/http/publicError"
import type { SpineStore, StatuteSectionVersion } from "@/platform/spine/store"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"

/**
 * Module 34 — Law Library Viewer (D5-2). Browse promoted statutes from the corpus reader and list judgments
 * that cite or interpret a section, respecting the caller's clearance for judgment classification labels.
 */

/** Optional browse metadata on memory-corpus section rows (kept off platform/spine/store.ts for the spine budget). */
export type MemoryStatuteSectionVersion = StatuteSectionVersion & {
  actName?: string
  statuteId?: string
  jurisdiction?: string
  sectionTitle?: string
}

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
  /** Corpus section→judgment link state for this section (not an empty docket). */
  sectionCitationLinkage: "available" | "partial" | "unavailable"
}

export type BookmarkAuthorityRef = {
  authorityKind: "statute_section" | "citation"
  authorityId: string
  classification: Classification
}

export type LawLibrarySource = {
  browse(query: LibraryBrowseQuery, clearance: Classification): Promise<LibraryBrowseResult>
  relatedJudgments(query: RelatedJudgmentsQuery, clearance: Classification): Promise<RelatedJudgmentsResult>
  sectionExists(sectionId: string): Promise<boolean>
  resolveBookmarkAuthority(ref: BookmarkAuthorityRef, callerClearance: Classification): Promise<BookmarkAuthorityRef>
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SLUG_RE = /^[a-z0-9][a-z0-9._/-]*$/i

function invalidQuery(): never {
  throw new PublicError("invalid_query", "invalid_query", 400)
}

function notFound(): never {
  throw new PublicError("not_found", "not_found", 404)
}

export function classificationsAtOrBelow(maxRank: number): Classification[] {
  return (Object.keys(CLASSIFICATION_RANKS) as Classification[]).filter((label) => classificationRank(label) <= maxRank)
}

const LIKE_ESCAPE_CHAR = "!"

/** Escape `%`, `_`, `\`, and `!` for SQL `ILIKE … ESCAPE '!'. */
export function escapeLikePattern(raw: string): string {
  return raw
    .replace(/!/g, "!!")
    .replace(/\\/g, "!\\")
    .replace(/%/g, "!%")
    .replace(/_/g, "!_")
}

export const SQL_LIKE_ESCAPE_CLAUSE = ` ESCAPE '${LIKE_ESCAPE_CHAR}'`

function parseStrictPositiveInt(value: unknown, min: number, max: number): number {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < min || value > max) invalidQuery()
    return value
  }
  if (typeof value !== "string" || value === "" || !/^[1-9]\d*$/.test(value)) invalidQuery()
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < min || n > max) invalidQuery()
  return n
}

function parseLimit(limit: unknown): number {
  if (limit === undefined || limit === "") return LIBRARY_DEFAULT_LIMIT
  return parseStrictPositiveInt(limit, 1, LIBRARY_MAX_LIMIT)
}

function parseOptionalFilter(value: unknown, max: number): string | undefined {
  if (value === undefined || value === "") return undefined
  if (typeof value !== "string" || value.length > max) invalidQuery()
  return value
}

function parseYear(year: unknown): number | undefined {
  if (year === undefined || year === "") return undefined
  if (typeof year === "string") return parseYear(parseStrictPositiveInt(year, 1800, 2200))
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1800 || year > 2200) invalidQuery()
  return year
}

export function parseUuid(id: unknown, code = "invalid_query"): string {
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    throw new PublicError(code, code, 400)
  }
  return id.toLowerCase()
}

function parseCorpusId(id: unknown): string {
  if (typeof id !== "string" || id.length < 1 || id.length > 200) invalidQuery()
  if (UUID_RE.test(id)) return id.toLowerCase()
  if (!SLUG_RE.test(id)) invalidQuery()
  return id
}

function parseSectionId(sectionId: unknown): string {
  if (sectionId === undefined || sectionId === "") invalidQuery()
  return parseCorpusId(sectionId)
}

function parseCursor(value: unknown): string | undefined {
  const raw = parseOptionalFilter(value, 200)
  if (raw === undefined) return undefined
  if (UUID_RE.test(raw) || SLUG_RE.test(raw)) return raw
  invalidQuery()
}

export function parseBrowseQuery(data: Record<string, unknown>): LibraryBrowseQuery {
  return {
    jurisdiction: parseOptionalFilter(data.jurisdiction, 80),
    actId: data.actId === undefined || data.actId === "" ? undefined : parseUuid(data.actId, "invalid_act_id"),
    subject: parseOptionalFilter(data.subject, 100),
    q: parseOptionalFilter(data.q, LIBRARY_QUERY_MAX),
    limit: parseLimit(data.limit),
    cursor: parseCursor(data.cursor),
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
    cursor: parseCursor(data.cursor),
  }
}

export function parseBookmarkUuid(authorityId: unknown): string {
  if (typeof authorityId !== "string" || !UUID_RE.test(authorityId)) notFound()
  return authorityId.toLowerCase()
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
  for (const row of store.sectionVersions as MemoryStatuteSectionVersion[]) {
    const sectionId = row.sectionId
    if (bySection.has(sectionId)) continue
    const actName = row.actName
    const jurisdiction = row.jurisdiction
    const statuteId = row.statuteId
    if (!actName || !jurisdiction || !statuteId) continue
    const sectionNumber = row.sectionTitle?.match(/^§?\s*(\S+)/)?.[1] ?? sectionId.slice(0, 8)
    bySection.set(sectionId, {
      sectionId,
      statuteId,
      sectionNumber,
      title: row.sectionTitle ?? null,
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
      const sectionHasVisibleLinks = (sectionKey: string): boolean => {
        const linkedSet = linkMap.get(sectionKey)
        if (!linkedSet?.size) return false
        for (const judgmentId of linkedSet) {
          const j = store.judgments.get(judgmentId)
          if (j?.classification && judgmentVisible(j.classification, maxRank)) return true
        }
        return false
      }
      let corpusHasLinks = false
      outer: for (const ids of linkMap.values()) {
        for (const judgmentId of ids) {
          const j = store.judgments.get(judgmentId)
          if (j?.classification && judgmentVisible(j.classification, maxRank)) {
            corpusHasLinks = true
            break outer
          }
        }
      }
      const sectionHasLinks = sectionHasVisibleLinks(query.sectionId)
      const linkage: RelatedJudgmentsResult["sectionCitationLinkage"] = !corpusHasLinks
        ? "unavailable"
        : sectionHasLinks
          ? "available"
          : "partial"
      if (linkage !== "available") {
        return {
          sectionId: query.sectionId,
          statuteHref: statuteHref(query.sectionId),
          items: [],
          nextCursor: null,
          sectionCitationLinkage: linkage,
        }
      }
      const linked = [...(linkMap.get(query.sectionId) ?? [])]
      let items: RelatedJudgmentItem[] = []
      for (const judgmentId of linked) {
        const j = store.judgments.get(judgmentId)
        if (!j) continue
        if (!j.classification || !judgmentVisible(j.classification, maxRank)) continue
        const classification = j.classification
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
      let start = 0
      if (query.cursor) {
        const idx = items.findIndex((r) => r.judgmentId === query.cursor)
        start = idx >= 0 ? idx + 1 : items.length
      }
      const page = items.slice(start, start + limit)
      const nextCursor =
        start + limit < items.length && page.length > 0 ? page[page.length - 1]!.judgmentId : null
      return {
        sectionId: query.sectionId,
        statuteHref: statuteHref(query.sectionId),
        items: page,
        nextCursor,
        sectionCitationLinkage: linkage,
      }
    },
    async sectionExists(sectionId) {
      return memorySections(store).some((s) => s.sectionId === sectionId)
    },
    async resolveBookmarkAuthority(ref, callerClearance) {
      const maxRank = clearanceMaxRank(callerClearance)
      if (ref.authorityKind === "citation") {
        const j = store.judgments.get(ref.authorityId)
        if (!j) notFound()
        if (!j.classification || !judgmentVisible(j.classification, maxRank)) notFound()
        return { ...ref, classification: j.classification }
      }
      const section = memorySections(store).find((s) => s.sectionId === ref.authorityId)
      if (!section) notFound()
      const classification: Classification = "public"
      if (!judgmentVisible(classification, maxRank)) notFound()
      return { ...ref, classification }
    },
  }
}

export type { CorpusUnavailableError }