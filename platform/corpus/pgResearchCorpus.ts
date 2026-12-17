/**
 * The research corpus reader (audit FA-D5-003, closes FA-D2WA-001; spec R2, R6-R12): D5 research's view of the firm's
 * published Annex A corpus on Postgres, for the court-ops core in the Next process. It reads only six relations, as a
 * login that is a member of `corpus_research_reader` (005, 006) and, for CONNECT only, `corpus_clients`, and of nothing else:
 * - `v_research_judgment` and `v_research_embedding` (005): the judgments and vectors visible under 004's rule
 *   (promoted, a bench, public, a finished publication, complete provenance);
 * - `v_authority_citation`, `v_authority_treatment`, `v_authority_pending_adverse` (004): their citations, overrulings and
 *   pending overrulings, as the F05 gate reads them;
 * - `corpus_metadata`: the publication contract, `last_refresh`, the live embedding model and dimension.
 *
 * One load is one snapshot: a pooled connection, `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, the role check (R11),
 * the metadata check (R12), the caller's plan (it validates a query vector against the live model), then the rows, then
 * `COMMIT`. The corpus-load statements are this module's constants; their only parameters are row caps and the live model.
 * The citation-viewer reads (Module 21) are a separate bounded page on the same six relations: a LIKE pattern, an optional
 * reporter token, a keyset cursor and a page size. They are a page, not a whole-corpus load, so a full page returns a cursor
 * instead of failing as `row_cap`. Every statement is bounded by `statement_timeout`. A corpus load's row set is a cap read
 * as `LIMIT cap + 1`: over a cap the load fails as `row_cap`, never with a truncated corpus (R9).
 *
 * It fails closed: anything it cannot read throws CorpusUnavailableError with a reason token (a driver error, classified as
 * the F05 reader classifies it; a login that can do more than read the six relations; a corpus that breaks its contract, is
 * stale, or is over a cap). A query the search refuses (the caller's plan throws a PublicError) passes through unchanged.
 * A programming error in this file is not wrapped: it fails the request.
 */
import pg from "pg"
import { PENDING_OVERRULING } from "@/functions/src/d4/authorityPending"
import type { CorpusReaderConfig } from "@/functions/src/d4/corpusReaderConfig"
import { likeContains } from "@/platform/library/citationView"
import { verdictFromTreatments, type Bench, type CitationVerdict, type TreatmentFact } from "@/services/d4-2/citationVerdict"
import { PublicError } from "@/platform/http/publicError"
import { CorpusUnavailableError, type CorpusUnavailableReason } from "@/services/d5-1/corpusUnavailable"
import {
  EMBEDDING_DIM,
  parseResearchEmbedding,
  rankResearchCorpus,
  type PreparedResearchQuery,
  type ResearchCorpus,
  type ResearchCorpusMeta,
  type ResearchDocument,
  type ResearchLoadPlan,
  type ResearchResult,
  type ResearchSource,
  type ResearchWholeCorpusIdf,
} from "@/services/d5-1/research"

/** Row caps (R9): judgments (their citations aggregated per judgment), overruling and pending rows, vectors. */
export const RESEARCH_MAX_JUDGMENTS = 20_000
export const RESEARCH_MAX_TREATMENTS = 20_000
export const RESEARCH_MAX_VECTORS = 5_000
/** Keyword candidate cap (FA-D5-003-R1-001): any query term may match; prefer higher term coverage, then rank in memory. */
export const RESEARCH_MAX_CANDIDATES = 10_000
/** Distinct (model, dimension) pairs a sane corpus can hold; more breaks the contract. */
const MAX_VECTOR_SHAPES = 100
/** Pool and timing (R9), as the F05 reader's. */
export const POOL_MAX = 3
export const CONNECT_TIMEOUT_MS = 3000
export const STATEMENT_TIMEOUT_MS = 5000
export const IDLE_TIMEOUT_MS = 10000
/** A last_refresh this far in the future is not trusted (F05 D19). */
export const FUTURE_SKEW_MS = 5 * 60 * 1000
/** The publication contract this reader understands (corpus_metadata.publication_contract, F19 D30). */
export const PUBLICATION_CONTRACT = "1"
export const APPLICATION_NAME = "sikander-d5-research"

/** The eight relations the research login may read, and nothing else (R2, R11; 006 adds the term index). */
export const RESEARCH_READABLE: readonly string[] = [
  "v_research_judgment",
  "v_research_embedding",
  "v_authority_citation",
  "v_authority_treatment",
  "v_authority_pending_adverse",
  "corpus_metadata",
  "corpus_research_term",
  "corpus_research_term_df",
]

const BENCHES: ReadonlySet<string> = new Set<Bench>(["single", "division", "full", "larger"])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isBench = (value: unknown): value is Bench => typeof value === "string" && BENCHES.has(value)
const unavailable = (reason: CorpusUnavailableReason) => new CorpusUnavailableError(reason)

// The F05 reader's classification of a driver error (functions/src/d4/corpusAuthorityStore.ts classifyPgError, plan D6),
// restated here because that module is not a pure Functions module the Next runtime may import (audit F18). A parity test
// (tests/fa-d5-003.research-source.test.ts) holds the two equal over every code and message they know.
const SQLSTATE_REASONS: Readonly<Record<string, CorpusUnavailableReason>> = {
  "42501": "permission",
  "28P01": "auth",
  "28000": "auth",
  "57014": "timeout",
  "42P01": "schema_missing",
  "42703": "schema_missing",
  "3D000": "schema_missing",
  // undefined_object: the role 005 creates (corpus_research_reader) is not there.
  "42704": "schema_missing",
  "57P01": "unreachable",
  "57P02": "unreachable",
  "57P03": "unreachable",
}
const NODE_REASONS: Readonly<Record<string, CorpusUnavailableReason>> = {
  ECONNREFUSED: "unreachable",
  ENOTFOUND: "unreachable",
  EHOSTUNREACH: "unreachable",
  ENETUNREACH: "unreachable",
  ECONNRESET: "unreachable",
  EPIPE: "unreachable",
  EAI_AGAIN: "unreachable",
  ETIMEDOUT: "timeout",
}
const TLS_CODES = /^(ERR_TLS_|ERR_SSL_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_(VERIFY|GET)_|CERT_|ERR_OSSL_)/
const TIMEOUT_MESSAGES = /^(timeout expired|Connection terminated due to connection timeout|Query read timeout)$/
// pg-pool's message when a call waited connectionTimeoutMillis in its queue: every connection was in use (F05 D24).
const POOL_BUSY_MESSAGE = "timeout exceeded when trying to connect"
const TLS_MESSAGES = /^The server does not support SSL connections$/

/** The reason for a driver error, from its SQLSTATE or Node code, or node-pg's own timeout and TLS messages; else "error". */
export function classifyResearchPgError(err: unknown): CorpusUnavailableReason {
  if (err instanceof CorpusUnavailableError) return err.reason
  if (err === null || typeof err !== "object") return "error"
  const { code, message } = err as { code?: unknown; message?: unknown }
  if (typeof code === "string") {
    if (SQLSTATE_REASONS[code]) return SQLSTATE_REASONS[code]
    if (/^08[0-9A-Z]{3}$/.test(code)) return "unreachable"
    if (NODE_REASONS[code]) return NODE_REASONS[code]
    if (TLS_CODES.test(code)) return "tls"
  }
  if (typeof message === "string") {
    if (message === POOL_BUSY_MESSAGE) return "busy"
    if (TIMEOUT_MESSAGES.test(message)) return "timeout"
    if (TLS_MESSAGES.test(message)) return "tls"
  }
  return "error"
}
const driverReason = classifyResearchPgError

const LAST_REFRESH = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/

/** corpus_metadata.last_refresh (F19 D30: YYYY-MM-DDTHH:MI:SS.ffffffZ, UTC) in epoch ms, or null (F05's parser, restated). */
export function parseResearchLastRefresh(value: unknown): number | null {
  if (typeof value !== "string") return null
  const m = LAST_REFRESH.exec(value)
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  const ms = Date.UTC(y, mo - 1, d, h, mi, s, Math.floor(Number(m[7]) / 1000))
  const back = new Date(ms)
  // A 30 February or a 25th hour does not round-trip.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== h || back.getUTCMinutes() !== mi || back.getUTCSeconds() !== s) {
    return null
  }
  return ms
}

// R11, F05 D7's allowlist under the research role. The session first: a role check reads no table, so a writer or
// superuser login is wrong_role, not a permission error on corpus_metadata.
// - It must inherit corpus_research_reader (005's role).
// - Membership is an allowlist: corpus_research_reader and, for CONNECT only, corpus_clients, and no other role.
//   pg_has_role(..., 'MEMBER') is transitive and ignores INHERIT and SET, so a SET-only grant, a chain through another
//   role, the database's owner and every predefined role (pg_read_all_data, ...) all count.
// - No role it is a member of, itself included, may be a superuser or hold CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS.
// - It must hold no write privilege on any relation in schema public, and neither USAGE nor UPDATE on any sequence there
//   (has_sequence_privilege raises on anything that is not a sequence, and the planner may test a qual before relkind =
//   'S', so a CASE fixes the order).
// - It must be able to SELECT (the table or any column) no relation in schema public but RESEARCH_READABLE.
// - The session must be read-only by default, not only inside this load's READ ONLY transaction.
// A database without 005 has no corpus_research_reader: pg_has_role raises 42704, which is schema_missing.
const ROLE_SQL = `SELECT pg_has_role('corpus_research_reader', 'USAGE') AS reader,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE pg_has_role(current_user, r.oid, 'MEMBER')
                  AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)) AS elevated,
       EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                WHERE r.rolname NOT IN (current_user, 'corpus_research_reader', 'corpus_clients')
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
       current_setting('default_transaction_read_only') AS session_read_only,
       current_setting('transaction_read_only') AS read_only`
const METADATA_SQL = `SELECT (SELECT value FROM public.corpus_metadata WHERE key = 'publication_contract') AS contract,
       (SELECT value FROM public.corpus_metadata WHERE key = 'last_refresh') AS last_refresh,
       (SELECT value FROM public.corpus_metadata WHERE key = 'embedding_model') AS embedding_model,
       (SELECT value FROM public.corpus_metadata WHERE key = 'embedding_dim') AS embedding_dim`
// Each visible judgment with its visible citations, in byte order (C collation), one row per judgment.
const DOCUMENTS_SQL = `SELECT j.judgment_id::text AS id, j.case_title AS title, j.bench_type,
       coalesce(array_agg(c.citation_text ORDER BY c.citation_text COLLATE "C") FILTER (WHERE c.citation_text IS NOT NULL),
                '{}'::text[]) AS citations
  FROM public.v_research_judgment j
  LEFT JOIN public.v_authority_citation c ON c.judgment_id = j.judgment_id
 GROUP BY j.judgment_id, j.case_title, j.bench_type
 ORDER BY j.judgment_id
 LIMIT $1`
// Only an overruling counts in the Module 33 rule; a pending or hidden one is reported, never absent (F05 D2, ruling 3).
const TREATMENTS_SQL = `SELECT k, treated, recorded, treating FROM (
  SELECT 'pending' AS k, treated_judgment_id::text AS treated, NULL::text AS recorded, NULL::text AS treating
    FROM public.v_authority_pending_adverse
  UNION ALL
  SELECT 'overruled', treated_judgment_id::text, treating_bench_type, treating_judgment_bench
    FROM public.v_authority_treatment WHERE treatment = 'overruled') t
 LIMIT $1`
const VECTOR_SHAPES_SQL = `SELECT model, vector_dims(embedding) AS dim
  FROM public.v_research_embedding
 GROUP BY model, vector_dims(embedding)
 ORDER BY model COLLATE "C", 2
 LIMIT $1`
const VECTORS_SQL = `SELECT judgment_id::text AS id, embedding::text AS v
  FROM public.v_research_embedding
 WHERE model = $1
 ORDER BY judgment_id
 LIMIT $2`
const TERM_DF_SQL = `SELECT term, doc_freq FROM public.corpus_research_term_df ORDER BY term COLLATE "C"`
const JUDGMENT_COUNT_SQL = `SELECT value FROM public.corpus_metadata WHERE key = 'research_judgment_count'`
const CANDIDATES_SQL = `SELECT t.judgment_id::text AS id
  FROM public.corpus_research_term t
 WHERE t.term = ANY ($1::text[])
 GROUP BY t.judgment_id
 ORDER BY count(DISTINCT t.term) DESC, t.judgment_id
 LIMIT $2`
const DOCUMENTS_BY_ID_SQL = `SELECT j.judgment_id::text AS id, j.case_title AS title, j.bench_type,
       coalesce(array_agg(c.citation_text ORDER BY c.citation_text COLLATE "C") FILTER (WHERE c.citation_text IS NOT NULL),
                '{}'::text[]) AS citations
  FROM public.v_research_judgment j
  LEFT JOIN public.v_authority_citation c ON c.judgment_id = j.judgment_id
 WHERE j.judgment_id = ANY ($1::uuid[])
 GROUP BY j.judgment_id, j.case_title, j.bench_type
 ORDER BY j.judgment_id`
const VECTORS_BY_ID_SQL = `SELECT judgment_id::text AS id, embedding::text AS v
  FROM public.v_research_embedding
 WHERE model = $1 AND judgment_id = ANY ($2::uuid[])`
const TREATMENTS_FOR_IDS_SQL = `SELECT k, treated, recorded, treating FROM (
  SELECT 'pending' AS k, treated_judgment_id::text AS treated, NULL::text AS recorded, NULL::text AS treating
    FROM public.v_authority_pending_adverse
   WHERE treated_judgment_id = ANY ($1::uuid[])
  UNION ALL
  SELECT 'overruled', treated_judgment_id::text, treating_bench_type, treating_judgment_bench
    FROM public.v_authority_treatment
   WHERE treatment = 'overruled' AND treated_judgment_id = ANY ($1::uuid[])) t`
// Module 21: a page of citation identity. PLD is a leading token; SCMR, CLC and YLR sit between spaces.
const CITATION_PAGE_SQL = `SELECT c.citation_text AS citation, c.judgment_id::text AS id, j.case_title AS title, j.bench_type
  FROM public.v_authority_citation c
  JOIN public.v_research_judgment j ON j.judgment_id = c.judgment_id
 WHERE c.citation_text ILIKE $1 ESCAPE '\\'
   AND ($2::text IS NULL OR (
         ($2 = 'PLD' AND c.citation_text LIKE 'PLD %')
         OR ($2 <> 'PLD' AND c.citation_text LIKE ('% ' || $2 || ' %'))
       ))
   AND ($3::text IS NULL OR c.citation_text > $3 COLLATE "C")
 ORDER BY c.citation_text COLLATE "C"
 LIMIT $4`
const CITATION_EXACT_SQL = `SELECT c.citation_text AS citation, c.judgment_id::text AS id, j.case_title AS title, j.bench_type
  FROM public.v_authority_citation c
  JOIN public.v_research_judgment j ON j.judgment_id = c.judgment_id
 WHERE c.citation_text = $1
 LIMIT 2`
const CITATION_BY_ID_SQL = `SELECT c.citation_text AS citation, j.judgment_id::text AS id, j.case_title AS title, j.bench_type
  FROM public.v_research_judgment j
  LEFT JOIN public.v_authority_citation c ON c.judgment_id = j.judgment_id
 WHERE j.judgment_id = $1::uuid
 ORDER BY c.citation_text COLLATE "C" NULLS LAST
 LIMIT $2`
const CITATION_PENDING_SQL = `SELECT 1 AS present
  FROM public.v_authority_pending_adverse
 WHERE treated_judgment_id = $1::uuid
 LIMIT 1`
const CITATION_REPORTER_TOKENS: ReadonlySet<string> = new Set(["PLD", "SCMR", "CLC", "YLR"])
const CITATION_PAGE_MAX = 100

export type ResearchCitationRow = {
  citation: string
  id: string
  caseTitle: string | null
  benchType: Bench
}

export type ResearchCitationOpen = ResearchCitationRow & {
  aliases: string[]
  treatment: CitationVerdict
  /** True when v_authority_pending_adverse names this judgment. The verdict may still be UNVERIFIED. */
  pending: boolean
}

type CitationSqlRow = { citation: unknown; id: unknown; title: unknown; bench_type: unknown }

function citationRow(r: CitationSqlRow): ResearchCitationRow | null {
  if (r.citation === null) return null
  if (
    typeof r.citation !== "string" ||
    r.citation === "" ||
    typeof r.id !== "string" ||
    !UUID.test(r.id) ||
    !isBench(r.bench_type) ||
    (r.title !== null && typeof r.title !== "string")
  ) {
    throw unavailable("inconsistent")
  }
  return { citation: r.citation, id: r.id, caseTitle: r.title, benchType: r.bench_type }
}

type CorpusIdfCache = { refreshKey: string; idf: ResearchWholeCorpusIdf }
let corpusIdfCache: CorpusIdfCache | null = null

/** Test-only: drop the per-process whole-corpus IDF cache. */
export function resetResearchCorpusIdfCacheForTests(): void {
  if (process.env.NODE_ENV === "production") throw new Error("resetResearchCorpusIdfCacheForTests is test-only")
  corpusIdfCache = null
}

/**
 * The Module 33 verdicts of the published corpus (R7): each judgment's overrulings, with the treating judgment's bench
 * and the bench the record states, plus PENDING_OVERRULING when an overruling of it is pending or hidden: the F05 gate's
 * facts (PgAuthorityStore.listTreatments) through the shared rule, so a hidden overruling never reads as good law.
 */
export function researchVerdicts(
  benchById: ReadonlyMap<string, Bench>,
  overrulings: ReadonlyArray<{ treatedId: string; recordedBench: Bench; treatingBench: Bench }>,
  pending: ReadonlySet<string>
): (ids: readonly string[]) => ReadonlyMap<string, CitationVerdict> {
  const facts = new Map<string, TreatmentFact[]>()
  for (const o of overrulings) {
    const list = facts.get(o.treatedId) ?? []
    list.push({ kind: "overruled", treatingJudgmentBench: o.treatingBench, recordedTreatingBench: o.recordedBench })
    facts.set(o.treatedId, list)
  }
  return (ids) => {
    const out = new Map<string, CitationVerdict>()
    for (const id of ids) {
      const bench = benchById.get(id)
      if (!bench) continue
      const own = [...(facts.get(id) ?? [])]
      if (pending.has(id)) own.push({ ...PENDING_OVERRULING })
      out.set(id, verdictFromTreatments(bench, own))
    }
    return out
  }
}

export type PgResearchOptions = {
  maxJudgments?: number
  maxTreatments?: number
  maxVectors?: number
  statementTimeoutMs?: number
  /** Replaces the session's startup options; only for a test that proves a session which is not read-only is refused. */
  sessionOptions?: string
}

export class PgResearchCorpus implements ResearchSource {
  private readonly pool: pg.Pool
  private readonly maxStalenessMs: number
  private readonly maxJudgments: number
  private readonly maxTreatments: number
  private readonly maxVectors: number

  constructor(config: CorpusReaderConfig, opts: PgResearchOptions = {}) {
    this.maxStalenessMs = config.maxStalenessHours * 3600_000
    this.maxJudgments = opts.maxJudgments ?? RESEARCH_MAX_JUDGMENTS
    this.maxTreatments = opts.maxTreatments ?? RESEARCH_MAX_TREATMENTS
    this.maxVectors = opts.maxVectors ?? RESEARCH_MAX_VECTORS
    const statementTimeout = opts.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS
    // Field by field (F05 D8): nothing from the URL beyond these reaches the driver.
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
      options: opts.sessionOptions ?? "-c default_transaction_read_only=on",
      statement_timeout: statementTimeout,
      query_timeout: statementTimeout + 1000,
    })
    // An idle client's error (the server went away) must not crash the process; the next load reports it.
    this.pool.on("error", () => undefined)
  }

  async end(): Promise<void> {
    await this.pool.end()
  }

  async searchPrepared(prepared: PreparedResearchQuery): Promise<ResearchResult> {
    const terms = prepared.text?.terms
    if (!terms?.length) throw unavailable("contract_missing")
    let client: pg.PoolClient | undefined
    try {
      client = await this.pool.connect()
    } catch (e) {
      throw unavailable(driverReason(e))
    }
    let committed = false
    try {
      await this.run(client, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", [])
      await this.checkRole(client)
      const meta = await this.checkMetadata(client)
      const refresh = (await this.run(client, `SELECT value FROM public.corpus_metadata WHERE key = 'last_refresh'`, [])).rows[0] as
        | { value: unknown }
        | undefined
      if (typeof refresh?.value !== "string") throw unavailable("contract_missing")
      const unitQuery =
        prepared.embedding === undefined ? null : parseResearchEmbedding(meta.embeddingModel, prepared.embedding)
      if (!(await this.termIndexWarm(client))) {
        await this.run(client, "ROLLBACK", [])
        committed = true
        client.release()
        client = undefined
        const corpus = await this.load((_m) => ({ vectors: unitQuery !== null }))
        if (unitQuery !== null && corpus.embeddingModel !== meta.embeddingModel) {
          throw new PublicError("search refuses: embedding_model mismatch")
        }
        return rankResearchCorpus(corpus, prepared, unitQuery)
      }
      const wholeCorpusIdf = await this.wholeCorpusIdf(client, refresh.value)
      const candidateRows = (await this.run(client, CANDIDATES_SQL, [terms, RESEARCH_MAX_CANDIDATES])).rows as Array<{
        id: unknown
      }>
      const candidateIds = candidateRows.map((r) => {
        if (typeof r.id !== "string" || !UUID.test(r.id)) throw unavailable("inconsistent")
        return r.id
      })
      const { documents, benchById } = await this.documentsByIds(client, candidateIds)
      const storedVectors = await this.vectorShapes(client)
      const vectors = unitQuery ? await this.vectorsByIds(client, meta.embeddingModel, candidateIds) : null
      const interim = rankResearchCorpus(
        {
          ...meta,
          documents,
          storedVectors,
          vectors,
          wholeCorpusIdf,
          verdicts: () => new Map(),
        },
        prepared,
        unitQuery
      )
      const verdicts = await this.verdictsForIds(client, benchById, interim.items.map((h) => h.entityId))
      await this.run(client, "COMMIT", [])
      committed = true
      return {
        ...interim,
        items: interim.items.map((hit) => ({
          ...hit,
          treatment: verdicts.get(hit.entityId) ?? "UNVERIFIED",
        })),
      }
    } finally {
      if (client) {
        if (!committed) await client.query("ROLLBACK").catch(() => undefined)
        client.release(committed ? undefined : true)
      }
    }
  }

  async load(plan: ResearchLoadPlan): Promise<ResearchCorpus> {
    let client: pg.PoolClient
    try {
      client = await this.pool.connect()
    } catch (e) {
      throw unavailable(driverReason(e))
    }
    let committed = false
    try {
      await this.run(client, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", [])
      await this.checkRole(client)
      const meta = await this.checkMetadata(client)
      // The caller's plan may refuse the query (a PublicError): it passes through unchanged.
      const { vectors: wantVectors } = plan(meta)
      const { documents, benchById } = await this.documents(client)
      const verdicts = await this.verdicts(client, benchById)
      const storedVectors = await this.vectorShapes(client)
      const vectors = wantVectors ? await this.vectors(client, meta.embeddingModel) : null
      await this.run(client, "COMMIT", [])
      committed = true
      return { ...meta, documents, storedVectors, vectors, verdicts }
    } finally {
      if (!committed) await client.query("ROLLBACK").catch(() => undefined)
      // A connection that failed mid-load is destroyed, not returned to the pool.
      client.release(committed ? undefined : true)
    }
  }

  /**
   * A page of citation identity from the research views (Module 21). `limit` is the page size (1..100);
   * the statement reads `limit + 1` rows so the caller can see whether another page exists. Landmarks,
   * headnotes and full text are not on these views.
   */
  async searchCitations(input: {
    literal: string
    reporter: string | null
    after: string | null
    limit: number
  }): Promise<ResearchCitationRow[]> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > CITATION_PAGE_MAX) {
      throw new Error("citation page limit")
    }
    if (input.reporter !== null && !CITATION_REPORTER_TOKENS.has(input.reporter)) throw new Error("citation reporter")
    if (typeof input.literal !== "string" || input.literal.length < 2 || input.literal.length > 200) {
      throw new Error("citation literal")
    }
    if (input.after !== null && (typeof input.after !== "string" || input.after.length > 500 || input.after.includes("\u0000"))) {
      throw new Error("citation cursor")
    }
    const rows = await this.withCitationReader(async (client) => {
      const found = await this.run(client, CITATION_PAGE_SQL, [
        likeContains(input.literal),
        input.reporter,
        input.after,
        input.limit + 1,
      ])
      return found.rows as CitationSqlRow[]
    })
    return rows.map((row) => {
      const parsed = citationRow(row)
      if (parsed === null) throw unavailable("inconsistent")
      return parsed
    })
  }

  /**
   * One judgment by its canonical citation or its id. Aliases are the other citation strings on the
   * same judgment. Treatment is the research verdict (overruled, pending, or unverified). Returns null
   * when the views have no such row. Two rows for one citation text is a broken contract.
   */
  async openCitation(input: { citation?: string; id?: string }): Promise<ResearchCitationOpen | null> {
    const byCitation = typeof input.citation === "string" && input.citation !== ""
    const byId = typeof input.id === "string" && UUID.test(input.id)
    if (byCitation === byId) throw new Error("citation open key")
    return this.withCitationReader(async (client) => {
      if (byCitation) {
        const found = await this.run(client, CITATION_EXACT_SQL, [input.citation])
        const rows = (found.rows as CitationSqlRow[]).map((row) => {
          const parsed = citationRow(row)
          if (parsed === null) throw unavailable("inconsistent")
          return parsed
        })
        if (rows.length === 0) return null
        if (rows.length > 1) throw unavailable("inconsistent")
        const row = rows[0]!
        const aliases = await this.citationAliases(client, row.id, row.citation)
        const verdict = await this.citationTreatment(client, row.id, row.benchType)
        return { ...row, aliases, ...verdict }
      }
      const found = await this.run(client, CITATION_BY_ID_SQL, [input.id, 21])
      const rows = (found.rows as CitationSqlRow[])
        .map((row) => citationRow(row))
        .filter((row): row is ResearchCitationRow => row !== null)
      if (rows.length === 0) return null
      const [first, ...rest] = rows
      const verdict = await this.citationTreatment(client, first.id, first.benchType)
      return { ...first, aliases: rest.map((row) => row.citation), ...verdict }
    })
  }

  private async citationAliases(client: pg.PoolClient, id: string, citation: string): Promise<string[]> {
    const found = await this.run(client, CITATION_BY_ID_SQL, [id, 21])
    return (found.rows as CitationSqlRow[])
      .map((row) => citationRow(row))
      .filter((row): row is ResearchCitationRow => row !== null && row.citation !== citation)
      .map((row) => row.citation)
  }

  private async citationTreatment(
    client: pg.PoolClient,
    id: string,
    bench: Bench
  ): Promise<{ treatment: CitationVerdict; pending: boolean }> {
    const pendingRows = await this.run(client, CITATION_PENDING_SQL, [id])
    const verdicts = await this.verdictsForIds(client, new Map([[id, bench]]), [id])
    return { treatment: verdicts.get(id) ?? "UNVERIFIED", pending: pendingRows.rows.length > 0 }
  }

  private async withCitationReader<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    let client: pg.PoolClient
    try {
      client = await this.pool.connect()
    } catch (e) {
      throw unavailable(driverReason(e))
    }
    let committed = false
    try {
      await this.run(client, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", [])
      await this.checkRole(client)
      await this.checkMetadata(client)
      const value = await fn(client)
      await this.run(client, "COMMIT", [])
      committed = true
      return value
    } finally {
      if (!committed) await client.query("ROLLBACK").catch(() => undefined)
      client.release(committed ? undefined : true)
    }
  }

  private async run(client: pg.PoolClient, sql: string, params: unknown[]): Promise<pg.QueryResult> {
    try {
      return await client.query(sql, params)
    } catch (e) {
      throw unavailable(driverReason(e))
    }
  }

  private async rowsUnder<R>(client: pg.PoolClient, sql: string, params: unknown[], cap: number): Promise<R[]> {
    const rows = (await this.run(client, sql, params)).rows as R[]
    if (rows.length > cap) throw unavailable("row_cap")
    return rows
  }

  private async checkRole(client: pg.PoolClient): Promise<void> {
    const role = (await this.run(client, ROLE_SQL, [RESEARCH_READABLE])).rows[0] as
      | { reader: unknown; elevated: unknown; other_role: unknown; writes: unknown; reads_more: unknown; session_read_only: unknown; read_only: unknown }
      | undefined
    if (
      !role ||
      role.reader !== true ||
      role.elevated !== false ||
      role.other_role !== false ||
      role.writes !== false ||
      role.reads_more !== false ||
      role.session_read_only !== "on" ||
      role.read_only !== "on"
    ) {
      throw unavailable("wrong_role")
    }
  }

  /** Publication contract '1', a well-formed and fresh last_refresh, and the live model and dimension (R12). */
  private async checkMetadata(client: pg.PoolClient): Promise<ResearchCorpusMeta> {
    const meta = (await this.run(client, METADATA_SQL, [])).rows[0] as
      | { contract: unknown; last_refresh: unknown; embedding_model: unknown; embedding_dim: unknown }
      | undefined
    if (meta?.contract !== PUBLICATION_CONTRACT) throw unavailable("contract_missing")
    const refreshed = parseResearchLastRefresh(meta.last_refresh)
    if (refreshed === null) throw unavailable("contract_missing")
    const wall = Date.now()
    if (refreshed - wall > FUTURE_SKEW_MS || wall - refreshed > this.maxStalenessMs) throw unavailable("stale")
    if (typeof meta.embedding_model !== "string" || typeof meta.embedding_dim !== "string") throw unavailable("contract_missing")
    return { embeddingModel: meta.embedding_model, embeddingDim: meta.embedding_dim }
  }

  /** True when a finished publication has stamped the term index (006 cold-start: missing until first refresh). */
  private async termIndexWarm(client: pg.PoolClient): Promise<boolean> {
    const countRow = (await this.run(client, JUDGMENT_COUNT_SQL, [])).rows[0] as { value: unknown } | undefined
    if (typeof countRow?.value !== "string") return false
    const judgmentCount = Number(countRow.value)
    if (!Number.isSafeInteger(judgmentCount) || judgmentCount < 0) return false
    if (judgmentCount === 0) return true
    const probe = await this.run(client, `SELECT 1 AS n FROM public.corpus_research_term_df LIMIT 1`, [])
    return probe.rows.length > 0
  }

  private async wholeCorpusIdf(client: pg.PoolClient, refreshKey: string): Promise<ResearchWholeCorpusIdf> {
    if (corpusIdfCache?.refreshKey === refreshKey) return corpusIdfCache.idf
    const dfRows = (await this.run(client, TERM_DF_SQL, [])).rows as Array<{ term: unknown; doc_freq: unknown }>
    const countRow = (await this.run(client, JUDGMENT_COUNT_SQL, [])).rows[0] as { value: unknown } | undefined
    const judgmentCount = Number(countRow?.value)
    if (!Number.isSafeInteger(judgmentCount) || judgmentCount < 0) throw unavailable("contract_missing")
    const docFreq = new Map<string, number>()
    for (const r of dfRows) {
      if (typeof r.term !== "string" || typeof r.doc_freq !== "number") throw unavailable("inconsistent")
      docFreq.set(r.term, r.doc_freq)
    }
    const idf = { judgmentCount, docFreq }
    corpusIdfCache = { refreshKey, idf }
    return idf
  }

  private async documentsByIds(
    client: pg.PoolClient,
    ids: readonly string[]
  ): Promise<{ documents: ResearchDocument[]; benchById: Map<string, Bench> }> {
    if (ids.length === 0) return { documents: [], benchById: new Map() }
    const rows = (await this.run(client, DOCUMENTS_BY_ID_SQL, [ids])).rows as Array<{
      id: unknown
      title: unknown
      bench_type: unknown
      citations: unknown
    }>
    const benchById = new Map<string, Bench>()
    const documents = rows.map((r): ResearchDocument => {
      if (
        typeof r.id !== "string" ||
        !UUID.test(r.id) ||
        (r.title !== null && typeof r.title !== "string") ||
        !isBench(r.bench_type) ||
        !Array.isArray(r.citations) ||
        !r.citations.every((c) => typeof c === "string")
      ) {
        throw unavailable("inconsistent")
      }
      benchById.set(r.id, r.bench_type)
      return { id: r.id, title: r.title ?? "", citations: r.citations as string[], benchType: r.bench_type }
    })
    return { documents, benchById }
  }

  private async vectorsByIds(client: pg.PoolClient, model: string, ids: readonly string[]): Promise<Map<string, readonly number[]>> {
    if (ids.length === 0) return new Map()
    const rows = (await this.run(client, VECTORS_BY_ID_SQL, [model, ids])).rows as Array<{ id: unknown; v: unknown }>
    const out = new Map<string, readonly number[]>()
    for (const r of rows) {
      if (typeof r.id !== "string" || typeof r.v !== "string") throw unavailable("inconsistent")
      let vector: unknown
      try {
        vector = JSON.parse(r.v)
      } catch {
        throw unavailable("inconsistent")
      }
      if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIM || !vector.every((x) => typeof x === "number")) {
        throw unavailable("inconsistent")
      }
      out.set(r.id, vector as number[])
    }
    return out
  }

  private async verdictsForIds(
    client: pg.PoolClient,
    benchById: ReadonlyMap<string, Bench>,
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, CitationVerdict>> {
    if (ids.length === 0) return new Map()
    const rows = (await this.run(client, TREATMENTS_FOR_IDS_SQL, [ids])).rows as Array<{
      k: unknown
      treated: unknown
      recorded: unknown
      treating: unknown
    }>
    const pending = new Set<string>()
    const overrulings: { treatedId: string; recordedBench: Bench; treatingBench: Bench }[] = []
    for (const r of rows) {
      if (typeof r.treated !== "string") throw unavailable("inconsistent")
      if (r.k === "pending") {
        pending.add(r.treated)
        continue
      }
      if (r.k !== "overruled" || !isBench(r.recorded) || !isBench(r.treating)) throw unavailable("inconsistent")
      overrulings.push({ treatedId: r.treated, recordedBench: r.recorded, treatingBench: r.treating })
    }
    return researchVerdicts(benchById, overrulings, pending)(ids)
  }

  private async documents(client: pg.PoolClient): Promise<{ documents: ResearchDocument[]; benchById: Map<string, Bench> }> {
    const rows = await this.rowsUnder<{ id: unknown; title: unknown; bench_type: unknown; citations: unknown }>(
      client,
      DOCUMENTS_SQL,
      [this.maxJudgments + 1],
      this.maxJudgments
    )
    const benchById = new Map<string, Bench>()
    const documents = rows.map((r): ResearchDocument => {
      if (
        typeof r.id !== "string" ||
        !UUID.test(r.id) ||
        (r.title !== null && typeof r.title !== "string") ||
        !isBench(r.bench_type) ||
        !Array.isArray(r.citations) ||
        !r.citations.every((c) => typeof c === "string")
      ) {
        throw unavailable("inconsistent")
      }
      benchById.set(r.id, r.bench_type)
      return { id: r.id, title: r.title ?? "", citations: r.citations as string[], benchType: r.bench_type }
    })
    return { documents, benchById }
  }

  private async verdicts(client: pg.PoolClient, benchById: ReadonlyMap<string, Bench>): Promise<ResearchCorpus["verdicts"]> {
    const rows = await this.rowsUnder<{ k: unknown; treated: unknown; recorded: unknown; treating: unknown }>(
      client,
      TREATMENTS_SQL,
      [this.maxTreatments + 1],
      this.maxTreatments
    )
    const pending = new Set<string>()
    const overrulings: { treatedId: string; recordedBench: Bench; treatingBench: Bench }[] = []
    for (const r of rows) {
      if (typeof r.treated !== "string") throw unavailable("inconsistent")
      if (r.k === "pending") {
        pending.add(r.treated)
        continue
      }
      if (r.k !== "overruled" || !isBench(r.recorded) || !isBench(r.treating)) throw unavailable("inconsistent")
      overrulings.push({ treatedId: r.treated, recordedBench: r.recorded, treatingBench: r.treating })
    }
    return researchVerdicts(benchById, overrulings, pending)
  }

  private async vectorShapes(client: pg.PoolClient): Promise<Array<{ model: string; dim: number }>> {
    const rows = (await this.run(client, VECTOR_SHAPES_SQL, [MAX_VECTOR_SHAPES + 1])).rows as Array<{ model: unknown; dim: unknown }>
    if (rows.length > MAX_VECTOR_SHAPES) throw unavailable("inconsistent")
    return rows.map((r) => {
      if (typeof r.model !== "string" || typeof r.dim !== "number") throw unavailable("inconsistent")
      return { model: r.model, dim: r.dim }
    })
  }

  private async vectors(client: pg.PoolClient, model: string): Promise<Map<string, readonly number[]>> {
    const rows = await this.rowsUnder<{ id: unknown; v: unknown }>(client, VECTORS_SQL, [model, this.maxVectors + 1], this.maxVectors)
    const out = new Map<string, readonly number[]>()
    for (const r of rows) {
      if (typeof r.id !== "string" || typeof r.v !== "string") throw unavailable("inconsistent")
      let vector: unknown
      try {
        vector = JSON.parse(r.v)
      } catch {
        throw unavailable("inconsistent")
      }
      if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIM || !vector.every((x) => typeof x === "number")) {
        throw unavailable("inconsistent")
      }
      out.set(r.id, vector as number[])
    }
    return out
  }
}
