/**
 * Law Library corpus reader (Module 34): reads promoted statutes and judgments through corpus_reader's v_* views only.
 */
import pg from "pg"
import type { CorpusReaderConfig } from "@/functions/src/d4/corpusReaderConfig"
import { CorpusUnavailableError, type CorpusUnavailableReason } from "@/services/d5-1/corpusUnavailable"
import {
  citationHref,
  classificationsAtOrBelow,
  escapeLikePattern,
  type BookmarkAuthorityRef,
  type LawLibrarySource,
  type LibraryBrowseQuery,
  type LibraryBrowseResult,
  type RelatedJudgmentsQuery,
  type RelatedJudgmentsResult,
  LIBRARY_DEFAULT_LIMIT,
  SQL_LIKE_ESCAPE_CLAUSE,
  statuteHref,
  clearanceMaxRank,
  judgmentVisible,
} from "@/services/d5-2/lawLibrary"
import type { Classification } from "@/platform/p1/types"
import { isClassification } from "@/platform/p1/types"
import { classifyResearchPgError } from "@/platform/corpus/pgResearchCorpus"
import { PublicError } from "@/platform/http/publicError"

export const LIBRARY_MAX_SECTIONS = 5_000
export const LIBRARY_MAX_JUDGMENTS = 2_000
export const POOL_MAX = 3
export const CONNECT_TIMEOUT_MS = 3000
export const STATEMENT_TIMEOUT_MS = 8000
export const IDLE_TIMEOUT_MS = 10000
export const APPLICATION_NAME = "sikander-d5-law-library"

const CLASSIFICATION_RANK_SQL = `CASE j.classification
  WHEN 'public' THEN 0
  WHEN 'internal' THEN 1
  WHEN 'confidential' THEN 2
  WHEN 'privileged' THEN 3
  WHEN 'privileged-restricted' THEN 4
  ELSE NULL END`

const READABLE = [
  "v_judgment",
  "v_citation",
  "v_treatment",
  "v_statute",
  "v_statute_section",
  "v_statute_section_version",
  "v_instrument",
  "v_court",
  "v_judge",
  "corpus_metadata",
] as const

const unavailable = (reason: CorpusUnavailableReason) => new CorpusUnavailableError(reason)

const ROLE_SQL = `SELECT pg_has_role('corpus_reader', 'USAGE') AS reader,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE pg_has_role(current_user, r.oid, 'MEMBER')
                  AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)) AS elevated,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE r.rolname NOT IN (current_user, 'corpus_reader', 'corpus_clients')
                  AND pg_has_role(current_user, r.oid, 'MEMBER')) AS other_role`

function notFound(): never {
  throw new PublicError("not_found", "not_found", 404)
}

export class PgLawLibraryCorpus implements LawLibrarySource {
  private pool: pg.Pool

  constructor(private readonly config: CorpusReaderConfig) {
    this.pool = new pg.Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: POOL_MAX,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      idleTimeoutMillis: IDLE_TIMEOUT_MS,
      ssl: config.ca ? { ca: config.ca, rejectUnauthorized: true } : false,
      application_name: APPLICATION_NAME,
    })
  }

  async end(): Promise<void> {
    await this.pool.end()
  }

  private async withClient<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    let client: pg.PoolClient
    try {
      client = await this.pool.connect()
    } catch (err) {
      throw unavailable(classifyResearchPgError(err))
    }
    try {
      await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`)
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
      const role = await client.query<{ reader: boolean; elevated: boolean; other_role: boolean }>(ROLE_SQL)
      const row = role.rows[0]
      if (!row?.reader || row.elevated || row.other_role) throw unavailable("wrong_role")
      const result = await fn(client)
      await client.query("COMMIT")
      return result
    } catch (err) {
      try {
        await client.query("ROLLBACK")
      } catch {
        /* ignore */
      }
      if (err instanceof CorpusUnavailableError || err instanceof PublicError) throw err
      throw unavailable(classifyResearchPgError(err))
    } finally {
      client.release()
    }
  }

  private async corpusHasSectionCitationLinks(client: pg.PoolClient, maxRank: number): Promise<boolean> {
    const probe = await client.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM public.v_judgment j
          WHERE (${CLASSIFICATION_RANK_SQL}) IS NOT NULL
            AND (${CLASSIFICATION_RANK_SQL}) <= $1
            AND jsonb_typeof(COALESCE(j.statutes_cited, '[]'::jsonb)) = 'array'
            AND jsonb_array_length(COALESCE(j.statutes_cited, '[]'::jsonb)) > 0
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(j.statutes_cited, '[]'::jsonb)) elem
               WHERE COALESCE(elem->>'section_id', elem->>'sectionId', '') <> ''
            )
       ) AS ok`,
      [maxRank]
    )
    return Boolean(probe.rows[0]?.ok)
  }

  private async sectionHasCitationLinks(client: pg.PoolClient, sectionId: string, maxRank: number): Promise<boolean> {
    const probe = await client.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM public.v_judgment j
          WHERE (${CLASSIFICATION_RANK_SQL}) IS NOT NULL
            AND (${CLASSIFICATION_RANK_SQL}) <= $2
            AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(j.statutes_cited, '[]'::jsonb)) elem
             WHERE elem->>'section_id' = $1 OR elem->>'sectionId' = $1
          )
       ) AS ok`,
      [sectionId, maxRank]
    )
    return Boolean(probe.rows[0]?.ok)
  }

  private async linkageForSection(
    client: pg.PoolClient,
    sectionId: string,
    maxRank: number
  ): Promise<"available" | "partial" | "unavailable"> {
    const global = await this.corpusHasSectionCitationLinks(client, maxRank)
    if (!global) return "unavailable"
    const forSection = await this.sectionHasCitationLinks(client, sectionId, maxRank)
    return forSection ? "available" : "partial"
  }

  async browse(query: LibraryBrowseQuery, clearance: Classification): Promise<LibraryBrowseResult> {
    void clearanceMaxRank(clearance)
    const limit = query.limit ?? LIBRARY_DEFAULT_LIMIT
    const params: unknown[] = []
    const where: string[] = []
    const push = (value: unknown) => {
      params.push(value)
      return `$${params.length}`
    }
    if (query.jurisdiction) where.push(`st.jurisdiction = ${push(query.jurisdiction)}`)
    if (query.actId) where.push(`st.id = ${push(query.actId)}::uuid`)
    if (query.subject) {
      const p = push(`%${escapeLikePattern(query.subject)}%`)
      where.push(
        `(st.name ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR COALESCE(st.short_name, '') ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE})`
      )
    }
    if (query.q) {
      const p = push(`%${escapeLikePattern(query.q)}%`)
      where.push(
        `(ss.section_number ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR COALESCE(ss.current_title, '') ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR st.name ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE})`
      )
    }
    if (query.cursor) {
      where.push(`ss.id::text > ${push(query.cursor)}`)
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : ""
    const cap = LIBRARY_MAX_SECTIONS
    const limitParam = push(limit + 1)
    return this.withClient(async (client) => {
      const sections = await client.query<{
        section_id: string
        statute_id: string
        section_number: string
        title: string | null
        act_name: string
        short_name: string | null
        jurisdiction: string
      }>(
        `SELECT ss.id::text AS section_id, st.id::text AS statute_id, ss.section_number,
                ss.current_title AS title, st.name AS act_name, st.short_name, st.jurisdiction
           FROM public.v_statute_section ss
           JOIN public.v_statute st ON st.id = ss.statute_id
           ${whereSql}
          ORDER BY ss.id::text
          LIMIT ${limitParam}`,
        params
      )
      if (sections.rows.length > cap) throw unavailable("row_cap")
      const items = sections.rows.slice(0, limit).map((r) => ({
        sectionId: r.section_id,
        statuteId: r.statute_id,
        sectionNumber: r.section_number,
        title: r.title,
        actName: r.act_name,
        shortName: r.short_name,
        jurisdiction: r.jurisdiction,
        subject: (r.short_name ?? r.act_name).split(/\s+/)[0]!.toLowerCase(),
        statuteHref: statuteHref(r.section_id),
      }))
      const facetRes = await client.query<{ jurisdiction: string; act_id: string; act_name: string }>(
        `SELECT DISTINCT st.jurisdiction, st.id::text AS act_id, st.name AS act_name
           FROM public.v_statute st ORDER BY st.jurisdiction, st.name LIMIT 500`
      )
      const jurisdictions = [...new Set(facetRes.rows.map((r) => r.jurisdiction))].sort()
      const acts = facetRes.rows.map((r) => ({ id: r.act_id, name: r.act_name, jurisdiction: r.jurisdiction }))
      const subjects = [...new Set(items.map((i) => i.subject))].sort()
      return {
        facets: { jurisdictions, subjects, acts },
        items,
        nextCursor: sections.rows.length > limit ? items[items.length - 1]!.sectionId : null,
      }
    })
  }

  async sectionExists(sectionId: string): Promise<boolean> {
    return this.withClient(async (client) => {
      if (!/^[0-9a-f-]{36}$/i.test(sectionId)) return false
      const hit = await client.query(`SELECT 1 FROM public.v_statute_section WHERE id = $1::uuid LIMIT 1`, [sectionId])
      return hit.rowCount !== null && hit.rowCount > 0
    })
  }

  async resolveBookmarkAuthority(ref: BookmarkAuthorityRef, callerClearance: Classification): Promise<BookmarkAuthorityRef> {
    const maxRank = clearanceMaxRank(callerClearance)
    const allowed = classificationsAtOrBelow(maxRank)
    return this.withClient(async (client) => {
      if (ref.authorityKind === "citation") {
        const row = await client.query<{ classification: string }>(
          `SELECT classification FROM public.v_judgment WHERE id = $1::uuid LIMIT 1`,
          [ref.authorityId]
        )
        const classification = row.rows[0]?.classification
        if (!isClassification(classification) || !judgmentVisible(classification, maxRank)) notFound()
        return { ...ref, classification }
      }
      const sec = await client.query(`SELECT 1 FROM public.v_statute_section WHERE id = $1::uuid LIMIT 1`, [ref.authorityId])
      if (!sec.rowCount) notFound()
      const classification: Classification = "public"
      if (!allowed.includes(classification)) notFound()
      return { ...ref, classification }
    })
  }

  async relatedJudgments(query: RelatedJudgmentsQuery, clearance: Classification): Promise<RelatedJudgmentsResult> {
    const maxRank = clearanceMaxRank(clearance)
    const limit = query.limit ?? LIBRARY_DEFAULT_LIMIT
    return this.withClient(async (client) => {
      if (!/^[0-9a-f-]{36}$/i.test(query.sectionId)) {
        throw new PublicError("not_found", "not_found", 404)
      }
      const sectionHit = await client.query(`SELECT 1 FROM public.v_statute_section WHERE id = $1::uuid LIMIT 1`, [
        query.sectionId,
      ])
      if (!sectionHit.rowCount) {
        throw new PublicError("not_found", "not_found", 404)
      }
      const linkage = await this.linkageForSection(client, query.sectionId, maxRank)
      if (linkage === "unavailable" || linkage === "partial") {
        return {
          sectionId: query.sectionId,
          statuteHref: statuteHref(query.sectionId),
          items: [],
          nextCursor: null,
          sectionCitationLinkage: linkage,
        }
      }
      const params: unknown[] = [query.sectionId, maxRank]
      const where: string[] = [
        `EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(j.statutes_cited, '[]'::jsonb)) elem
            WHERE elem->>'section_id' = $1
              OR elem->>'sectionId' = $1
         )`,
        `(${CLASSIFICATION_RANK_SQL}) IS NOT NULL AND (${CLASSIFICATION_RANK_SQL}) <= $2`,
      ]
      const push = (value: unknown) => {
        params.push(value)
        return `$${params.length}`
      }
      if (query.courtId) {
        const escaped = escapeLikePattern(query.courtId)
        const p = push(`%${escaped}%`)
        where.push(
          `(c.abbreviation ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR c.full_name ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR c.id::text = ${push(query.courtId)})`
        )
      }
      if (query.year) where.push(`EXTRACT(YEAR FROM j.decision_date)::int = ${push(query.year)}`)
      if (query.q) {
        const p = push(`%${escapeLikePattern(query.q)}%`)
        where.push(`(j.case_title ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE} OR EXISTS (
          SELECT 1 FROM public.v_citation cit WHERE cit.judgment_id = j.id AND cit.citation_text ILIKE ${p}${SQL_LIKE_ESCAPE_CLAUSE}
        ))`)
      }
      if (query.cursor) {
        if (!/^[0-9a-f-]{36}$/i.test(query.cursor)) {
          throw new PublicError("invalid_query", "invalid_query", 400)
        }
        where.push(`j.id::text > ${push(query.cursor)}`)
      }
      const limitParam = push(limit + 1)
      const rows = await client.query<{
        judgment_id: string
        case_title: string
        classification: string
        court_label: string | null
        decision_year: number | null
        citation_text: string | null
      }>(
        `SELECT j.id::text AS judgment_id, j.case_title, j.classification,
                COALESCE(c.abbreviation, c.full_name) AS court_label,
                EXTRACT(YEAR FROM j.decision_date)::int AS decision_year,
                (SELECT cit.citation_text FROM public.v_citation cit
                  WHERE cit.judgment_id = j.id ORDER BY cit.year DESC NULLS LAST, cit.citation_text LIMIT 1) AS citation_text
           FROM public.v_judgment j
           LEFT JOIN public.v_court c ON c.id = j.court_id
          WHERE ${where.join(" AND ")}
          ORDER BY j.id::text
          LIMIT ${limitParam}`,
        params
      )
      if (rows.rows.length > LIBRARY_MAX_JUDGMENTS) throw unavailable("row_cap")
      const pageRows = rows.rows.slice(0, limit)
      const items = pageRows.map((r) => ({
        judgmentId: r.judgment_id,
        caseTitle: r.case_title,
        primaryCitation: r.citation_text,
        courtLabel: r.court_label,
        decisionYear: r.decision_year,
        classification: r.classification as Classification,
        citationHref: citationHref(r.judgment_id),
      }))
      const nextCursor =
        rows.rows.length > limit && pageRows.length > 0 ? pageRows[pageRows.length - 1]!.judgment_id : null
      return {
        sectionId: query.sectionId,
        statuteHref: statuteHref(query.sectionId),
        items,
        nextCursor,
        sectionCitationLinkage: "available",
      }
    })
  }
}

void READABLE