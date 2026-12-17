/**
 * Read-only statutes adapter over Annex A views as `corpus_reader` (001, narrowed by 005). It does
 * not use `corpus_authority_reader` (those views omit act name and section number) and does not
 * invent text. Dates travel as `::text`.
 */
import { logger } from "firebase-functions"
import pg from "pg"
import { encodeCursor } from "../d1/pagination"
import { classifyPgError, FUTURE_SKEW_MS, parseLastRefresh, PUBLICATION_CONTRACT } from "../d4/corpusAuthorityStore"
import type { CorpusReaderConfig } from "../d4/corpusReaderConfig"
import { MIN_VERSION_CONFIDENCE } from "@/services/d4-2/sectionInForce"
import type { SearchHit, SectionRecord, SectionVersion, StatuteLibrary, StatuteLibraryPage, StatuteSummary } from "./types"
import { StatuteLibraryUnavailableError, type StatuteLibraryUnavailableReason } from "./unavailable"

export const POOL_MAX = 3
export const CONNECT_TIMEOUT_MS = 3000
export const STATEMENT_TIMEOUT_MS = 5000
export const IDLE_TIMEOUT_MS = 10000
export const STATE_TTL_MS = 30000
export const BREAKER_OPEN_MS = 30000
export const APPLICATION_NAME = "sikander-d5-statutes"
export const SEARCH_ROW_CAP = 50

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const unavailable = (reason: StatuteLibraryUnavailableReason) => new StatuteLibraryUnavailableError(reason)

/** Relations 001 still grants `corpus_reader` after 005 (FA-DATA-003). */
export const LIBRARY_READABLE: readonly string[] = [
  "corpus_metadata",
  "v_citation",
  "v_court",
  "v_instrument",
  "v_judge",
  "v_judgment",
  "v_statute",
  "v_statute_section",
  "v_statute_section_version",
  "v_treatment",
]

const ROLE_SQL = `SELECT pg_has_role('corpus_reader', 'USAGE') AS reader,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE pg_has_role(current_user, r.oid, 'MEMBER')
                  AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)) AS elevated,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE r.rolname NOT IN (current_user, 'corpus_reader', 'corpus_clients')
                  AND pg_has_role(current_user, r.oid, 'MEMBER')) AS other_role,
       EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                  AND (has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       OR has_any_column_privilege(c.oid, 'INSERT,UPDATE,REFERENCES')))
         OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                     WHERE c.relnamespace = 'public'::regnamespace
                       AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'USAGE,UPDATE') ELSE false END) AS writes,
       EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                  AND c.relname <> ALL ($1::text[])
                  AND has_any_column_privilege(c.oid, 'SELECT')) AS reads_more,
       current_setting('transaction_read_only') AS read_only`
const METADATA_SQL = `SELECT (SELECT value FROM public.corpus_metadata WHERE key = 'publication_contract') AS contract,
       (SELECT value FROM public.corpus_metadata WHERE key = 'last_refresh') AS last_refresh`

const STATUTE_COLS = `id::text AS id, name, short_name, year_enacted, jurisdiction, status`
const LIST_SQL = `SELECT ${STATUTE_COLS} FROM public.v_statute
 WHERE ($1::text IS NULL OR jurisdiction = $1)
   AND ($2::text IS NULL OR name ILIKE $2 ESCAPE '\\' OR short_name ILIKE $2 ESCAPE '\\')
   AND ($3::text IS NULL OR name > $3 OR (name = $3 AND id::text > $4))
 ORDER BY name, id
 LIMIT $5`
const GET_STATUTE_SQL = `SELECT ${STATUTE_COLS} FROM public.v_statute WHERE id = $1::uuid`
const GET_SECTIONS_SQL = `SELECT id::text AS id, section_number, chapter, current_title
  FROM public.v_statute_section WHERE statute_id = $1::uuid ORDER BY section_number, id`
const GET_SECTION_SQL = `SELECT ss.id::text AS section_id, ss.section_number, ss.chapter, ss.current_title,
       st.id::text AS statute_id, st.name, st.short_name, st.year_enacted, st.jurisdiction, st.status
  FROM public.v_statute_section ss
  JOIN public.v_statute st ON st.id = ss.statute_id
 WHERE ss.id = $1::uuid`
const GET_VERSIONS_SQL = `SELECT v.id::text AS version_id, v.version_no, v.effective_from::text AS effective_from,
       v.effective_to::text AS effective_to, v.title, v.text, v.version_confidence,
       v.amending_instrument_id::text AS amending_instrument_id
  FROM public.v_statute_section_version v
 WHERE v.section_id = $1::uuid
 ORDER BY v.effective_from, v.version_no`
const GET_INSTRUMENT_SQL = `SELECT id::text AS id, type, number, date::text AS date, title, gazette_ref
  FROM public.v_instrument WHERE id = $1::uuid`
const SEARCH_ACT_SQL = `SELECT ${STATUTE_COLS} FROM public.v_statute
 WHERE (name ILIKE $1 ESCAPE '\\' OR short_name ILIKE $1 ESCAPE '\\')
   AND ($2::text IS NULL OR jurisdiction = $2)
 ORDER BY name, id LIMIT $3`
const SEARCH_SECTION_SQL = `SELECT ss.id::text AS section_id, ss.section_number, ss.chapter, ss.current_title,
       st.id::text AS statute_id, st.name, st.short_name, st.year_enacted, st.jurisdiction, st.status
  FROM public.v_statute_section ss
  JOIN public.v_statute st ON st.id = ss.statute_id
 WHERE (ss.section_number ILIKE $1 ESCAPE '\\' OR ss.current_title ILIKE $1 ESCAPE '\\')
   AND ($2::text IS NULL OR st.jurisdiction = $2)
 ORDER BY st.name, ss.section_number, ss.id
 LIMIT $3`
const SEARCH_TEXT_SQL = `SELECT DISTINCT ON (ss.id) ss.id::text AS section_id, ss.section_number, ss.chapter, ss.current_title,
       st.id::text AS statute_id, st.name, st.short_name, st.year_enacted, st.jurisdiction, st.status
  FROM public.v_statute_section_version v
  JOIN public.v_statute_section ss ON ss.id = v.section_id
  JOIN public.v_statute st ON st.id = ss.statute_id
 WHERE v.text ILIKE $1 ESCAPE '\\'
   AND v.version_confidence > ${MIN_VERSION_CONFIDENCE}
   AND v.version_confidence <= 1
   AND ($2::text IS NULL OR st.jurisdiction = $2)
 ORDER BY ss.id, v.effective_from DESC NULLS LAST
 LIMIT $3`

const NO_BREAKER: ReadonlySet<StatuteLibraryUnavailableReason> = new Set(["inconsistent", "circuit_open", "busy"])

function likeContains(q: string): string {
  return `%${q.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`
}

function mapReason(reason: string): StatuteLibraryUnavailableReason {
  if (reason === "pending_review" || reason === "budget") return "error"
  return reason as StatuteLibraryUnavailableReason
}

function asStatute(row: {
  id: unknown
  name: unknown
  short_name: unknown
  year_enacted: unknown
  jurisdiction: unknown
  status: unknown
}): StatuteSummary {
  if (typeof row.id !== "string" || typeof row.name !== "string" || typeof row.jurisdiction !== "string") {
    throw unavailable("inconsistent")
  }
  if (row.short_name !== null && typeof row.short_name !== "string") throw unavailable("inconsistent")
  if (row.year_enacted !== null && typeof row.year_enacted !== "number") throw unavailable("inconsistent")
  if (row.status !== null && typeof row.status !== "string") throw unavailable("inconsistent")
  return {
    id: row.id,
    name: row.name,
    shortName: row.short_name,
    yearEnacted: row.year_enacted,
    jurisdiction: row.jurisdiction,
    status: row.status,
  }
}

export class PgStatuteLibrary implements StatuteLibrary {
  private readonly pool: pg.Pool
  private readonly now: () => number
  private readonly maxStalenessMs: number
  private stateCheckedAt: number | null = null
  private openUntil = 0
  private busyLoggedAt = Number.NEGATIVE_INFINITY

  constructor(config: CorpusReaderConfig, deps: { now?: () => number; sessionOptions?: string } = {}) {
    this.now = deps.now ?? Date.now
    this.maxStalenessMs = config.maxStalenessHours * 3600_000
    this.pool = new pg.Pool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      ssl: config.ca === null ? false : { ca: config.ca, rejectUnauthorized: true },
      max: POOL_MAX,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      idleTimeoutMillis: IDLE_TIMEOUT_MS,
      allowExitOnIdle: true,
      application_name: APPLICATION_NAME,
      options: deps.sessionOptions ?? "-c default_transaction_read_only=on",
      statement_timeout: STATEMENT_TIMEOUT_MS,
      query_timeout: STATEMENT_TIMEOUT_MS + 1000,
    })
    this.pool.on("error", () => undefined)
  }

  async end(): Promise<void> {
    await this.pool.end()
  }

  async listStatutes(q: {
    jurisdiction?: string
    q?: string
    limit: number
    after?: { name: string; id: string }
  }): Promise<StatuteLibraryPage<StatuteSummary>> {
    return this.guarded(async () => {
      const pattern = q.q ? likeContains(q.q) : null
      const rows = await this.query<Parameters<typeof asStatute>[0]>(LIST_SQL, [
        q.jurisdiction ?? null,
        pattern,
        q.after?.name ?? null,
        q.after?.id ?? null,
        q.limit + 1,
      ])
      const page = rows.slice(0, q.limit).map(asStatute)
      const last = page[page.length - 1]
      return {
        items: page,
        nextCursor: rows.length > q.limit && last ? encodeCursor(last.name, last.id) : null,
      }
    })
  }

  async getStatute(statuteId: string): Promise<{ statute: StatuteSummary; sections: Array<Omit<SectionRecord, "versions" | "statute">> } | null> {
    if (!UUID.test(statuteId)) return null
    return this.guarded(async () => {
      const statutes = await this.query<Parameters<typeof asStatute>[0]>(GET_STATUTE_SQL, [statuteId])
      if (statutes.length === 0) return null
      if (statutes.length > 1) throw unavailable("inconsistent")
      const statute = asStatute(statutes[0]!)
      const sections = await this.query<{ id: unknown; section_number: unknown; chapter: unknown; current_title: unknown }>(
        GET_SECTIONS_SQL,
        [statuteId]
      )
      return {
        statute,
        sections: sections.map((row) => {
          if (typeof row.id !== "string" || typeof row.section_number !== "string") throw unavailable("inconsistent")
          if (row.chapter !== null && typeof row.chapter !== "string") throw unavailable("inconsistent")
          if (row.current_title !== null && typeof row.current_title !== "string") throw unavailable("inconsistent")
          return {
            sectionId: row.id,
            sectionNumber: row.section_number,
            chapter: row.chapter,
            currentTitle: row.current_title,
          }
        }),
      }
    })
  }

  async getSection(sectionId: string): Promise<SectionRecord | null> {
    if (!UUID.test(sectionId)) return null
    return this.guarded(async () => {
      const heads = await this.query<{
        section_id: unknown
        section_number: unknown
        chapter: unknown
        current_title: unknown
        statute_id: unknown
        name: unknown
        short_name: unknown
        year_enacted: unknown
        jurisdiction: unknown
        status: unknown
      }>(GET_SECTION_SQL, [sectionId])
      if (heads.length === 0) return null
      if (heads.length > 1) throw unavailable("inconsistent")
      const head = heads[0]!
      if (typeof head.section_id !== "string" || typeof head.section_number !== "string") throw unavailable("inconsistent")
      if (head.chapter !== null && typeof head.chapter !== "string") throw unavailable("inconsistent")
      if (head.current_title !== null && typeof head.current_title !== "string") throw unavailable("inconsistent")
      const statute = asStatute({
        id: head.statute_id,
        name: head.name,
        short_name: head.short_name,
        year_enacted: head.year_enacted,
        jurisdiction: head.jurisdiction,
        status: head.status,
      })
      const versionRows = await this.query<{
        version_id: unknown
        version_no: unknown
        effective_from: unknown
        effective_to: unknown
        title: unknown
        text: unknown
        version_confidence: unknown
        amending_instrument_id: unknown
      }>(GET_VERSIONS_SQL, [sectionId])
      const versions: SectionVersion[] = []
      for (const row of versionRows) {
        if (
          typeof row.version_id !== "string" ||
          typeof row.version_no !== "number" ||
          typeof row.effective_from !== "string" ||
          (row.effective_to !== null && typeof row.effective_to !== "string") ||
          (row.title !== null && typeof row.title !== "string") ||
          typeof row.text !== "string" ||
          (row.version_confidence !== null && typeof row.version_confidence !== "number") ||
          (row.amending_instrument_id !== null && typeof row.amending_instrument_id !== "string")
        ) {
          throw unavailable("inconsistent")
        }
        let amendingInstrument: SectionVersion["amendingInstrument"] = null
        if (row.amending_instrument_id) {
          const instruments = await this.query<{
            id: unknown
            type: unknown
            number: unknown
            date: unknown
            title: unknown
            gazette_ref: unknown
          }>(GET_INSTRUMENT_SQL, [row.amending_instrument_id])
          const inst = instruments[0]
          if (inst) {
            if (typeof inst.id !== "string") throw unavailable("inconsistent")
            amendingInstrument = {
              id: inst.id,
              type: typeof inst.type === "string" ? inst.type : null,
              number: typeof inst.number === "string" ? inst.number : null,
              date: typeof inst.date === "string" ? inst.date : null,
              title: typeof inst.title === "string" ? inst.title : null,
              gazetteRef: typeof inst.gazette_ref === "string" ? inst.gazette_ref : null,
            }
          }
        }
        versions.push({
          versionId: row.version_id,
          versionNo: row.version_no,
          effectiveFrom: row.effective_from,
          effectiveTo: row.effective_to,
          title: row.title,
          text: row.text,
          versionConfidence: row.version_confidence,
          amendingInstrument,
        })
      }
      return {
        sectionId: head.section_id,
        sectionNumber: head.section_number,
        chapter: head.chapter,
        currentTitle: head.current_title,
        statute,
        versions,
      }
    })
  }

  async search(q: { act?: string; section?: string; q?: string; jurisdiction?: string; limit: number }): Promise<SearchHit[]> {
    const limit = Math.min(Math.max(q.limit, 1), SEARCH_ROW_CAP)
    const jurisdiction = q.jurisdiction ?? null
    return this.guarded(async () => {
      const hits: SearchHit[] = []
      const seen = new Set<string>()
      const push = (hit: SearchHit) => {
        const key = `${hit.match}:${hit.statute.id}:${hit.sectionId}`
        if (seen.has(key)) return
        seen.add(key)
        hits.push(hit)
      }
      if (q.act) {
        const rows = await this.query<Parameters<typeof asStatute>[0]>(SEARCH_ACT_SQL, [likeContains(q.act), jurisdiction, limit])
        for (const row of rows) {
          const statute = asStatute(row)
          push({
            statute,
            sectionId: "",
            sectionNumber: "",
            chapter: null,
            currentTitle: null,
            match: "act",
          })
        }
      }
      if (q.section) {
        const rows = await this.query<{
          section_id: unknown
          section_number: unknown
          chapter: unknown
          current_title: unknown
          statute_id: unknown
          name: unknown
          short_name: unknown
          year_enacted: unknown
          jurisdiction: unknown
          status: unknown
        }>(SEARCH_SECTION_SQL, [likeContains(q.section), jurisdiction, limit])
        for (const row of rows) {
          if (typeof row.section_id !== "string" || typeof row.section_number !== "string") throw unavailable("inconsistent")
          push({
            statute: asStatute({
              id: row.statute_id,
              name: row.name,
              short_name: row.short_name,
              year_enacted: row.year_enacted,
              jurisdiction: row.jurisdiction,
              status: row.status,
            }),
            sectionId: row.section_id,
            sectionNumber: row.section_number,
            chapter: typeof row.chapter === "string" ? row.chapter : null,
            currentTitle: typeof row.current_title === "string" ? row.current_title : null,
            match: "section",
          })
        }
      }
      if (q.q) {
        const titleRows = await this.query<{
          section_id: unknown
          section_number: unknown
          chapter: unknown
          current_title: unknown
          statute_id: unknown
          name: unknown
          short_name: unknown
          year_enacted: unknown
          jurisdiction: unknown
          status: unknown
        }>(SEARCH_SECTION_SQL, [likeContains(q.q), jurisdiction, limit])
        for (const row of titleRows) {
          if (typeof row.section_id !== "string" || typeof row.section_number !== "string") throw unavailable("inconsistent")
          push({
            statute: asStatute({
              id: row.statute_id,
              name: row.name,
              short_name: row.short_name,
              year_enacted: row.year_enacted,
              jurisdiction: row.jurisdiction,
              status: row.status,
            }),
            sectionId: row.section_id,
            sectionNumber: row.section_number,
            chapter: typeof row.chapter === "string" ? row.chapter : null,
            currentTitle: typeof row.current_title === "string" ? row.current_title : null,
            match: "title",
          })
        }
        const textRows = await this.query<{
          section_id: unknown
          section_number: unknown
          chapter: unknown
          current_title: unknown
          statute_id: unknown
          name: unknown
          short_name: unknown
          year_enacted: unknown
          jurisdiction: unknown
          status: unknown
        }>(SEARCH_TEXT_SQL, [likeContains(q.q), jurisdiction, limit])
        for (const row of textRows) {
          if (typeof row.section_id !== "string" || typeof row.section_number !== "string") throw unavailable("inconsistent")
          push({
            statute: asStatute({
              id: row.statute_id,
              name: row.name,
              short_name: row.short_name,
              year_enacted: row.year_enacted,
              jurisdiction: row.jurisdiction,
              status: row.status,
            }),
            sectionId: row.section_id,
            sectionNumber: row.section_number,
            chapter: typeof row.chapter === "string" ? row.chapter : null,
            currentTitle: typeof row.current_title === "string" ? row.current_title : null,
            match: "text",
          })
        }
      }
      return hits.slice(0, limit)
    })
  }

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    if (this.now() < this.openUntil) throw unavailable("circuit_open")
    try {
      return await fn()
    } catch (e) {
      if (!(e instanceof StatuteLibraryUnavailableError)) throw e
      if (!NO_BREAKER.has(e.reason)) {
        this.openUntil = this.now() + BREAKER_OPEN_MS
        this.stateCheckedAt = null
        logger.warn("d5.statute_library_unavailable", { reason: e.reason })
      } else if (e.reason === "busy" && this.now() - this.busyLoggedAt >= BREAKER_OPEN_MS) {
        this.busyLoggedAt = this.now()
        logger.warn("d5.statute_library_unavailable", { reason: "busy" })
      }
      throw e
    }
  }

  private async query<R>(sql: string, params: unknown[]): Promise<R[]> {
    await this.checkState()
    return (await this.run(sql, params)).rows as R[]
  }

  private async run(sql: string, params: unknown[]): Promise<pg.QueryResult> {
    try {
      return await this.pool.query(sql, params)
    } catch (e) {
      throw unavailable(mapReason(classifyPgError(e)))
    }
  }

  private async checkState(): Promise<void> {
    const at = this.now()
    if (this.stateCheckedAt !== null && at - this.stateCheckedAt < STATE_TTL_MS) return
    const role = (await this.run(ROLE_SQL, [LIBRARY_READABLE])).rows[0] as
      | { reader: unknown; elevated: unknown; other_role: unknown; writes: unknown; reads_more: unknown; read_only: unknown }
      | undefined
    if (
      !role ||
      role.reader !== true ||
      role.elevated !== false ||
      role.other_role !== false ||
      role.writes !== false ||
      role.reads_more !== false ||
      role.read_only !== "on"
    ) {
      throw unavailable("wrong_role")
    }
    const meta = (await this.run(METADATA_SQL, [])).rows[0] as { contract: unknown; last_refresh: unknown } | undefined
    if (meta?.contract !== PUBLICATION_CONTRACT) throw unavailable("contract_missing")
    const refreshed = parseLastRefresh(meta.last_refresh)
    if (refreshed === null) throw unavailable("contract_missing")
    const wall = Date.now()
    if (refreshed - wall > FUTURE_SKEW_MS || wall - refreshed > this.maxStalenessMs) throw unavailable("stale")
    this.stateCheckedAt = at
  }
}
