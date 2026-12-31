/**
 * L3.5 Unreported Judgments HTTP ops.
 * Manual paste/DOCX only. source = unreported on every stored row.
 * No URL fetch, no OCR, no P1, no writes into the reported corpus.
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp, type DocumentData, type DocumentSnapshot, type QueryDocumentSnapshot } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { docxPlainText } from "@/platform/d3/docxText"
import { parseSearchText } from "@/platform/library/citationView"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { parsePage } from "../../d1/pagination"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { exportBytes } from "../../d4/contractMaker/exportBinary"
import { activeCitationCorpus } from "../citationCorpus"
import { keywordsOf } from "../knowledge/chunk"
import { markUnverifiedExcerpt, neverLower } from "../knowledge/classify"
import {
  activeMember,
  asKind,
  asScope,
  badQuery,
  effectiveJudgmentLabel,
  liveMatterLabel,
  maxClassification,
  notFound,
  parseId,
  requireUnreportedRead,
  requireUnreportedWrite,
  scopeAllows,
  withinClearance,
} from "./access"
import { formatUnreportedCitation } from "./citation"
import { openUnreportedCursor, sealUnreportedCursor, unreportedQueryHash } from "./cursor"
import { extractJudgmentMeta } from "./extract"
import { judgmentTextHash } from "./hash"
import { unreportedJudgmentId } from "./ids"
import {
  EXCERPT_CHARS,
  MAX_FIELD_CHARS,
  MAX_JUDGMENT_CHARS,
  MAX_PARTIES,
  MAX_PARTY_CHARS,
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  MAX_SEARCH_HITS,
  MAX_TITLE_CHARS,
  REQUIRES_VERIFICATION,
  SOURCE_FILTERS,
  UNREPORTED_JUDGMENTS,
  UNREPORTED_SOURCE,
  type ReportedHit,
  type SourceFilter,
  type UnreportedExportFormat,
  type UnreportedHit,
  type UnreportedJudgmentView,
  type UnreportedKind,
  type UnreportedScope,
} from "./types"

const FETCH_FIELDS = ["url", "href", "sourceUrl", "fetchUrl", "pageUrl", "remoteUrl"] as const
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/
/**
 * Soft page for an explicit truncated+cursor answer. The firmId equality query is
 * walked with startAfter until empty or this many pages; a lawyer is never told
 * there are no hits while unread pages remain.
 */
const SCAN_PAGE = 80
const MAX_SCAN_PAGES = 32

/** Test seam only; production always walks 80×32. Inert when NODE_ENV is production. */
export const unreportedSearchTestSeam: { scanPage?: number; maxScanPages?: number } = {}

function scanLimits(): { page: number; pages: number } {
  if (process.env.NODE_ENV === "production") return { page: SCAN_PAGE, pages: MAX_SCAN_PAGES }
  return {
    page: unreportedSearchTestSeam.scanPage ?? SCAN_PAGE,
    pages: unreportedSearchTestSeam.maxScanPages ?? MAX_SCAN_PAGES,
  }
}

const NARROW_QUERY_HINT = "narrow the query"

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
}

function createdMs(value: unknown): number {
  return value instanceof Timestamp ? value.toMillis() : 0
}

function refuseFetch(data: Data): void {
  for (const key of FETCH_FIELDS) {
    if (data[key] !== undefined && data[key] !== null && data[key] !== "") throw badQuery()
  }
  if (data.kind === "url") throw badQuery()
}

function capText(text: string): string {
  return text.length > MAX_JUDGMENT_CHARS ? text.slice(0, MAX_JUDGMENT_CHARS) : text
}

function parseKind(value: unknown): UnreportedKind {
  const kind = asKind(value)
  if (kind === null) throw badQuery()
  return kind
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || CONTROL.test(value)) throw new HttpError(400, "invalid_title")
  const title = value.trim()
  if (title.length > MAX_TITLE_CHARS) throw new HttpError(400, "invalid_title")
  return title
}

function parseLabel(value: unknown): Classification {
  if (!isKnownClassification(value)) throw badQuery()
  return value
}

function parseFilter(value: unknown): SourceFilter {
  if (typeof value !== "string" || !(SOURCE_FILTERS as readonly string[]).includes(value)) throw badQuery()
  return value as SourceFilter
}

function parseExportFormat(value: unknown): UnreportedExportFormat {
  if (value !== "pdf" && value !== "docx") throw new HttpError(400, "invalid_format")
  return value
}

function clipField(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string" || CONTROL.test(value)) throw badQuery()
  const t = value.replace(/\s+/g, " ").trim()
  if (!t) return null
  return t.length > MAX_FIELD_CHARS ? t.slice(0, MAX_FIELD_CHARS) : t
}

function parseParties(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw badQuery()
  const out: string[] = []
  for (const item of value.slice(0, MAX_PARTIES)) {
    if (typeof item !== "string" || CONTROL.test(item)) throw badQuery()
    const t = item.replace(/\s+/g, " ").trim()
    if (!t) continue
    out.push(t.length > MAX_PARTY_CHARS ? t.slice(0, MAX_PARTY_CHARS) : t)
  }
  return out
}

function parseQuery(value: unknown): string {
  if (typeof value !== "string") throw badQuery()
  const q = value.trim()
  if (q.length < 2 || q.length > MAX_QUERY_CHARS || CONTROL.test(q)) throw badQuery()
  return q
}

function parseOptionalMatter(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  return parseId(value)
}

/** Firm-wide requires explicit scope "firm" and a present matterId === null. Missing field fails closed. */
function resolveScopeAndMatter(data: Data): { scope: UnreportedScope; matterId: string | null } {
  const scope = asScope(data.scope)
  if (scope === null) throw badQuery()
  if (scope === "firm") {
    if (!(Object.hasOwn(data, "matterId") && data.matterId === null)) throw badQuery()
    return { scope: "firm", matterId: null }
  }
  const matterId = parseOptionalMatter(data.matterId)
  if (matterId === null) throw badQuery()
  return { scope: "matter", matterId }
}

function readPaste(data: Data): string {
  if (typeof data.text !== "string" || data.text.trim() === "") throw badQuery()
  if (CONTROL.test(data.text)) throw badQuery()
  return capText(data.text)
}

function readDocx(data: Data): string {
  if (typeof data.docxBase64 !== "string" || data.docxBase64 === "") throw badQuery()
  let bytes: Buffer
  try {
    bytes = Buffer.from(data.docxBase64, "base64")
  } catch {
    throw badQuery()
  }
  if (bytes.length === 0) throw badQuery()
  const text = docxPlainText(bytes)
  if (text === null || text.trim() === "") throw badQuery()
  return capText(text)
}

function readBodyText(kind: UnreportedKind, data: Data): string {
  return kind === "docx" ? readDocx(data) : readPaste(data)
}

function present(id: string, row: DocumentData, live: Classification): UnreportedJudgmentView {
  const kind = asKind(row.kind)
  const scope = asScope(row.scope)
  if (kind === null || scope === null) throw notFound()
  return {
    judgmentId: id,
    source: UNREPORTED_SOURCE,
    kind,
    scope,
    matterId: typeof row.matterId === "string" ? row.matterId : null,
    classification: live,
    title: typeof row.title === "string" ? row.title : "",
    parties: Array.isArray(row.parties) ? row.parties.filter((p: unknown): p is string => typeof p === "string") : [],
    court: typeof row.court === "string" ? row.court : null,
    decisionDate: typeof row.decisionDate === "string" ? row.decisionDate : null,
    caseNumber: typeof row.caseNumber === "string" ? row.caseNumber : null,
    coram: typeof row.coram === "string" ? row.coram : null,
    text: typeof row.plainText === "string" ? row.plainText : "",
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

export async function loadJudgmentForCaller(
  caller: Caller,
  judgmentId: string
): Promise<{ id: string; row: DocumentData; label: Classification }> {
  if (!isSafeDocId(judgmentId)) throw badQuery()
  const snap = await adminDb().collection(UNREPORTED_JUDGMENTS).doc(judgmentId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId) throw notFound()
  if (row.source !== UNREPORTED_SOURCE) throw notFound()
  if (asKind(row.kind) === null) throw notFound()
  if (!(await scopeAllows(caller, row))) throw notFound()
  const live = await effectiveJudgmentLabel(caller, row)
  if (live === null) throw notFound()
  if (!withinClearance(live, caller.clearanceLevel)) throw notFound()
  return { id: judgmentId, row, label: live }
}

async function findAccessibleDuplicate(caller: Caller, textHash: string): Promise<string | null> {
  const snaps = await adminDb().collection(UNREPORTED_JUDGMENTS).where("textHash", "==", textHash).limit(20).get()
  for (const snap of snaps.docs) {
    const row = snap.data()
    if (!row || row.firmId !== caller.firmId) continue
    try {
      if (!(await scopeAllows(caller, row))) continue
      const live = await effectiveJudgmentLabel(caller, row)
      if (live === null || !withinClearance(live, caller.clearanceLevel)) continue
      return snap.id
    } catch (err) {
      if (err instanceof HttpError && (err.status === 404 || err.status === 400)) continue
      throw err
    }
  }
  return null
}

export const extractJudgmentMetaOp: FirmOperation<{
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  coram: string | null
  source: typeof UNREPORTED_SOURCE
  verification: typeof REQUIRES_VERIFICATION
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "unreported",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const kind = parseKind(data.kind)
    if (data.scope !== undefined && data.scope !== null && data.scope !== "" && asScope(data.scope) === null) {
      throw badQuery()
    }
    const scope = asScope(data.scope)
    const matterHint = parseOptionalMatter(data.matterId)
    if (scope === "firm") {
      await requireUnreportedWrite(caller, "firm", null)
    } else if (matterHint) {
      await requireUnreportedRead(caller, matterHint)
      if (!(await activeMember(caller, matterHint))) throw notFound()
      const matter = await liveMatterLabel(caller, matterHint)
      if (matter === null) throw notFound()
      if (!withinClearance(matter, caller.clearanceLevel)) throw notFound()
    } else {
      await requireUnreportedRead(caller)
    }
    const text = readBodyText(kind, data)
    audit.target = UNREPORTED_JUDGMENTS
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    const meta = extractJudgmentMeta(text)
    return { ...meta, source: UNREPORTED_SOURCE, verification: REQUIRES_VERIFICATION }
  },
}

export const uploadUnreportedOp: FirmOperation<{
  judgmentId: string
  source: typeof UNREPORTED_SOURCE
  matterId: string | null
  classification: Classification
  duplicate: false
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "unreported",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const kind = parseKind(data.kind)
    const title = parseTitle(data.title)
    const supplied = parseLabel(data.classification)
    const { scope, matterId } = resolveScopeAndMatter(data)
    await requireUnreportedWrite(caller, scope, matterId)
    if (matterId) {
      recordOperationMatter(matterId)
      if (!(await activeMember(caller, matterId))) throw notFound()
    }
    const labels: Classification[] = [supplied]
    if (matterId) {
      const matter = await liveMatterLabel(caller, matterId)
      if (matter === null) throw notFound()
      labels.push(matter)
    }
    const computed = neverLower(null, maxClassification(...labels))
    if (!withinClearance(computed, caller.clearanceLevel)) throw notFound()
    const plainText = readBodyText(kind, data)
    const textHash = judgmentTextHash(plainText)
    const existing = await findAccessibleDuplicate(caller, textHash)
    if (existing) throw new HttpError(409, "duplicate")
    const parties = parseParties(data.parties)
    const court = clipField(data.court)
    const decisionDate = clipField(data.decisionDate)
    const caseNumber = clipField(data.caseNumber)
    const coram = clipField(data.coram)
    const judgmentId = unreportedJudgmentId(caller.firmId, randomUUID())
    audit.classification = computed
    audit.target = `${UNREPORTED_JUDGMENTS}/${judgmentId}`
    const ref = adminDb().collection(UNREPORTED_JUDGMENTS).doc(judgmentId)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, {
        firmId: caller.firmId,
        source: UNREPORTED_SOURCE,
        kind,
        scope,
        matterId,
        classification: computed,
        title,
        parties,
        court,
        decisionDate,
        caseNumber,
        coram,
        plainText,
        textHash,
        keywords: keywordsOf(plainText),
        createdBy: caller.uid,
        updatedBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    return { judgmentId, source: UNREPORTED_SOURCE, matterId, classification: computed, duplicate: false }
  },
}

export const getUnreportedOp: FirmOperation<UnreportedJudgmentView> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "unreported",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const judgmentId = parseId(data.judgmentId)
    await requireUnreportedRead(caller, typeof data.matterId === "string" && data.matterId !== "" ? parseId(data.matterId) : undefined)
    const loaded = await loadJudgmentForCaller(caller, judgmentId)
    if (typeof loaded.row.matterId === "string") await requireUnreportedRead(caller, loaded.row.matterId)
    audit.target = `${UNREPORTED_JUDGMENTS}/${judgmentId}`
    audit.classification = loaded.label
    await audit.allow()
    return present(loaded.id, loaded.row, loaded.label)
  },
}

function invalidCursor(): never {
  throw new HttpError(400, "invalid_cursor")
}

async function callerCanRead(caller: Caller, row: DocumentData): Promise<boolean> {
  if (!(await scopeAllows(caller, row))) return false
  const live = await effectiveJudgmentLabel(caller, row)
  return live !== null && withinClearance(live, caller.clearanceLevel)
}

async function searchUnreported(
  caller: Caller,
  q: string,
  filterMatter: string | null,
  limit: number,
  cursor: string | null
): Promise<{ items: UnreportedHit[]; nextCursor: string | null; truncated: boolean; hint: string | null }> {
  const terms = keywordsOf(q, MAX_QUERY_TERMS)
  const ranked: Array<{ ms: number; id: string; hit: UnreportedHit }> = []
  const col = adminDb().collection(UNREPORTED_JUDGMENTS)
  const limits = scanLimits()
  const qHash = unreportedQueryHash({ q, matterId: filterMatter })
  let after: QueryDocumentSnapshot | DocumentSnapshot | undefined
  let rankAfterId: string | null = null
  if (cursor) {
    const opened = openUnreportedCursor(cursor, { uid: caller.uid, firmId: caller.firmId, q: qHash })
    if (opened.k === "s") {
      const snap = await col.doc(opened.a).get()
      const row = snap.data()
      if (!snap.exists || row === undefined || row.firmId !== caller.firmId || !(await callerCanRead(caller, row))) {
        invalidCursor()
      }
      after = snap
    } else {
      rankAfterId = opened.a
    }
  }
  let truncated = false
  let lastReadableScannedId: string | null = null
  for (let page = 0; page < limits.pages; page += 1) {
    // firmId equality uses the automatic single-field index; startAfter on the
    // snapshot continues in document-id order without a new composite.
    const query = after
      ? col.where("firmId", "==", caller.firmId).limit(limits.page).startAfter(after)
      : col.where("firmId", "==", caller.firmId).limit(limits.page)
    const snaps = await query.get()
    if (snaps.empty) break
    for (const snap of snaps.docs) {
      const row = snap.data()
      if (!row || row.source !== UNREPORTED_SOURCE) continue
      if (asKind(row.kind) === null) continue
      if (!(await scopeAllows(caller, row))) continue
      const live = await effectiveJudgmentLabel(caller, row)
      if (live === null || !withinClearance(live, caller.clearanceLevel)) continue
      lastReadableScannedId = snap.id
      if (filterMatter !== null && row.matterId !== filterMatter) continue
      const keywords = Array.isArray(row.keywords) ? row.keywords.filter((k: unknown): k is string => typeof k === "string") : []
      const hay = `${typeof row.title === "string" ? row.title : ""} ${typeof row.plainText === "string" ? row.plainText : ""}`.toLowerCase()
      let score = 0
      for (const term of terms) {
        if (keywords.includes(term) || hay.includes(term)) score += 1
      }
      if (score === 0 && terms.length > 0) continue
      const text = typeof row.plainText === "string" ? row.plainText : ""
      const excerpt = markUnverifiedExcerpt(text.length > EXCERPT_CHARS ? text.slice(0, EXCERPT_CHARS) : text)
      ranked.push({
        ms: createdMs(row.createdAt),
        id: snap.id,
        hit: {
          judgmentId: snap.id,
          source: UNREPORTED_SOURCE,
          title: typeof row.title === "string" ? row.title : "",
          excerpt,
          classification: live,
          matterId: typeof row.matterId === "string" ? row.matterId : null,
          parties: Array.isArray(row.parties) ? row.parties.filter((p: unknown): p is string => typeof p === "string") : [],
          court: typeof row.court === "string" ? row.court : null,
          decisionDate: typeof row.decisionDate === "string" ? row.decisionDate : null,
          caseNumber: typeof row.caseNumber === "string" ? row.caseNumber : null,
          score,
        },
      })
    }
    after = snaps.docs[snaps.docs.length - 1]
    if (snaps.size < limits.page) break
    if (page === limits.pages - 1) truncated = true
  }
  ranked.sort((a, b) => b.hit.score - a.hit.score || b.ms - a.ms || b.id.localeCompare(a.id))
  let start = 0
  if (rankAfterId !== null) {
    const idx = ranked.findIndex((row) => row.id === rankAfterId)
    if (idx < 0) invalidCursor()
    start = idx + 1
  }
  const page = ranked.slice(start, start + Math.min(limit, MAX_SEARCH_HITS))
  const last = page[page.length - 1]
  const rankedNext =
    last && start + page.length < ranked.length
      ? sealUnreportedCursor({ kind: "r", uid: caller.uid, firmId: caller.firmId, q: qHash, afterId: last.id })
      : null
  let nextCursor: string | null = null
  let hint: string | null = null
  if (truncated) {
    if (lastReadableScannedId) {
      nextCursor = sealUnreportedCursor({
        kind: "s",
        uid: caller.uid,
        firmId: caller.firmId,
        q: qHash,
        afterId: lastReadableScannedId,
      })
    } else {
      hint = NARROW_QUERY_HINT
    }
  } else {
    nextCursor = rankedNext
  }
  return {
    items: page.map((row) => row.hit),
    nextCursor,
    truncated,
    hint,
  }
}

async function searchReported(q: string, limit: number): Promise<{ items: ReportedHit[]; unavailable: string | null }> {
  try {
    const bound = parseSearchText(q)
    if (bound === null) return { items: [], unavailable: null }
    const page = await activeCitationCorpus().search({ q: bound, reporter: null, limit, cursor: null })
    const items: ReportedHit[] = page.items.slice(0, MAX_SEARCH_HITS).map((hit) => ({
      source: "reported" as const,
      id: hit.id,
      citation: hit.citation,
      caseTitle: hit.caseTitle ?? "",
      excerpt: markUnverifiedExcerpt(hit.caseTitle ?? hit.citation),
    }))
    return { items, unavailable: null }
  } catch (err) {
    if (err instanceof CorpusUnavailableError) return { items: [], unavailable: err.message || "corpus_unavailable" }
    if (err instanceof HttpError && (err.status === 503 || err.code === "corpus_unavailable")) {
      return { items: [], unavailable: "corpus_unavailable" }
    }
    throw err
  }
}

export const searchWithSourceFilterOp: FirmOperation<{
  filter: SourceFilter
  unreported: UnreportedHit[]
  reported: ReportedHit[]
  reportedUnavailable: string | null
  nextCursor: string | null
  truncated: boolean
  hint: string | null
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "unreported",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const filter = parseFilter(data.filter)
    const q = parseQuery(data.q ?? data.query)
    const filterMatter = parseOptionalMatter(data.matterId)
    await requireUnreportedRead(caller, filterMatter ?? undefined)
    if (filterMatter) {
      const matter = await liveMatterLabel(caller, filterMatter)
      if (matter === null) throw notFound()
    }
    const { limit, cursor } = parsePage(data)
    audit.target = UNREPORTED_JUDGMENTS
    let unreported: UnreportedHit[] = []
    let nextCursor: string | null = null
    let truncated = false
    let hint: string | null = null
    let reported: ReportedHit[] = []
    let reportedUnavailable: string | null = null
    if (filter === "unreported" || filter === "both") {
      const page = await searchUnreported(caller, q, filterMatter, limit, cursor)
      unreported = page.items
      nextCursor = page.nextCursor
      truncated = page.truncated
      hint = page.hint
    }
    if (filter === "reported" || filter === "both") {
      const page = await searchReported(q, limit)
      reported = page.items
      reportedUnavailable = page.unavailable
    }
    await audit.allow()
    return { filter, unreported, reported, reportedUnavailable, nextCursor, truncated, hint }
  },
}

export const exportUnreportedCitationOp: FirmOperation<{
  judgmentId: string
  source: typeof UNREPORTED_SOURCE
  classification: Classification
  format: UnreportedExportFormat
  filename: string
  mediaType: string
  bytesBase64: string
  citation: string
  verification: typeof REQUIRES_VERIFICATION
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "unreported",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const judgmentId = parseId(data.judgmentId)
    const format = parseExportFormat(data.format)
    await requireUnreportedRead(caller)
    const loaded = await loadJudgmentForCaller(caller, judgmentId)
    audit.classification = loaded.label
    audit.target = `${UNREPORTED_JUDGMENTS}/${judgmentId}`
    const view = present(loaded.id, loaded.row, loaded.label)
    const citation = formatUnreportedCitation(view)
    const exported = exportBytes(format, `Unreported citation ${judgmentId}`, citation)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    return {
      judgmentId,
      source: UNREPORTED_SOURCE,
      classification: loaded.label,
      format,
      filename: `unreported-citation-${judgmentId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      citation,
      verification: REQUIRES_VERIFICATION,
    }
  },
}
