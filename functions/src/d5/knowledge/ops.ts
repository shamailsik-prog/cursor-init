/**
 * Module 16 Knowledge Injection HTTP ops.
 * User-supplied paste, DOCX, or a readable draft. Keyword index only.
 * No URL fetch (OR-4). No embeddings. No provider keys.
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp, type DocumentData, type DocumentReference } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { docxPlainText } from "@/platform/d3/docxText"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../../d4/drafts"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { checkPermission } from "../../p5/permission"
import { parsePage } from "../../d1/pagination"
import { loadMatterLabel, notFound, parseId, requireResearch, withinClearance, badQuery } from "../compendium/access"
import { chunkText, keywordsOf } from "./chunk"
import { markUnverifiedExcerpt, maxClassification, neverLower } from "./classify"
import { dropChunks, sourcePatch, writeChunks } from "./indexWrite"
import { knowledgeSourceId, knowledgeTermId } from "./ids"
import {
  EXCERPT_CHARS,
  HIT_PROVENANCE,
  HIT_VERIFICATION,
  INJECTION_STATUSES,
  KNOWLEDGE_CHUNKS,
  KNOWLEDGE_SCOPES,
  KNOWLEDGE_SOURCES,
  KNOWLEDGE_TERMS,
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  MAX_SEARCH_HITS,
  MAX_SOURCE_CHARS,
  NON_DRAFT_SOURCE_KINDS,
  SOURCE_KINDS,
  SOURCE_TYPES,
  type InjectionStatus,
  type KnowledgeHit,
  type KnowledgeScope,
  type KnowledgeSourceView,
  type KnowledgeStatusView,
  type SourceKind,
  type SourceType,
} from "./types"

const FETCH_FIELDS = ["url", "href", "sourceUrl", "fetchUrl", "pageUrl", "remoteUrl"] as const
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const PARENT_CACHE_CAP = 40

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

function parseKind(value: unknown): SourceKind {
  if (typeof value !== "string" || !(SOURCE_KINDS as readonly string[]).includes(value)) throw badQuery()
  return value as SourceKind
}

function parseSourceType(value: unknown): SourceType {
  if (typeof value !== "string" || !(SOURCE_TYPES as readonly string[]).includes(value)) throw badQuery()
  return value as SourceType
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || CONTROL.test(value)) throw new HttpError(400, "invalid_title")
  const title = value.trim()
  if (title.length > 200) throw new HttpError(400, "invalid_title")
  return title
}

function parseLabel(value: unknown): Classification {
  if (!isKnownClassification(value)) throw badQuery()
  return value
}

function parseMatterId(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  return parseId(value)
}

function parseScope(value: unknown): KnowledgeScope | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value === "string" && (KNOWLEDGE_SCOPES as readonly string[]).includes(value)) return value as KnowledgeScope
  throw badQuery()
}

function resolveScopeAndMatter(data: Data): { scope: KnowledgeScope; matterId: string | null } {
  const matterId = parseMatterId(data.matterId)
  const scope = parseScope(data.scope)
  if (scope === "firm") {
    if (matterId !== null) throw badQuery()
    return { scope: "firm", matterId: null }
  }
  if (scope === "matter") {
    if (matterId === null) throw badQuery()
    return { scope: "matter", matterId }
  }
  if (matterId !== null) return { scope: "matter", matterId }
  return { scope: "firm", matterId: null }
}

function capText(text: string): string {
  return text.length > MAX_SOURCE_CHARS ? text.slice(0, MAX_SOURCE_CHARS) : text
}

function labelled(value: unknown): Classification | null {
  return isKnownClassification(value) ? value : null
}

function hideUnlabelled(row: DocumentData): boolean {
  return labelled(row.classification) === null
}

function asScope(value: unknown): KnowledgeScope | null {
  return typeof value === "string" && (KNOWLEDGE_SCOPES as readonly string[]).includes(value) ? (value as KnowledgeScope) : null
}

/** Partner-only write gate (template.manage). Deny maps to 404, matching knowledge reads. */
async function requireKnowledgeWrite(caller: Caller): Promise<void> {
  const decision = await checkPermission(caller, "template.manage")
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw notFound()
}

async function memberOf(caller: Caller, matterId: string): Promise<boolean> {
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) return false
  const row = snap.data()
  if (row?.active === false) return false
  return true
}

async function matterVisible(caller: Caller, matterId: string): Promise<boolean> {
  try {
    await loadMatterLabel(caller, matterId)
    return true
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return false
    throw err
  }
}

/** Firm-wide requires explicit scope "firm" and a stored null matterId. Missing field fails closed. */
async function scopeAllows(caller: Caller, row: DocumentData): Promise<boolean> {
  const scope = asScope(row.scope)
  if (scope === "firm") return Object.hasOwn(row, "matterId") && row.matterId === null
  if (scope === "matter") {
    if (typeof row.matterId !== "string") return false
    if (!(await memberOf(caller, row.matterId))) return false
    return matterVisible(caller, row.matterId)
  }
  return false
}

async function liveDraftLabel(
  firmId: string,
  draftId: string,
  cache: Map<string, Classification | null>
): Promise<Classification | null> {
  if (cache.has(draftId)) return cache.get(draftId) ?? null
  let live: Classification | null = null
  if (isSafeDocId(draftId)) {
    const row = (await adminDb().collection("drafts").doc(draftId).get()).data()
    if (row && row.firmId === firmId) live = labelled(row.classification)
  }
  cache.set(draftId, live)
  return live
}

function isNonDraftKind(value: unknown): boolean {
  return typeof value === "string" && (NON_DRAFT_SOURCE_KINDS as readonly string[]).includes(value)
}

/** Stored label, raised by the live draft when kind is draft. Missing, empty, or unknown kind fails closed. */
async function foldLiveDraft(
  firmId: string,
  row: DocumentData,
  cache: Map<string, Classification | null>
): Promise<Classification | null> {
  const stored = labelled(row.classification)
  if (stored === null) return null
  if (isNonDraftKind(row.kind)) return stored
  if (row.kind !== "draft") return null
  const draftId = typeof row.draftId === "string" ? row.draftId : ""
  if (!draftId) return null
  const live = await liveDraftLabel(firmId, draftId, cache)
  if (live === null) return null
  return maxClassification(stored, live)
}

/** Stored label folded with the live draft and, for matter-scope, the live matter. */
async function effectiveSourceLabel(
  caller: Caller,
  row: DocumentData,
  drafts: Map<string, Classification | null>
): Promise<Classification | null> {
  const live = await foldLiveDraft(caller.firmId, row, drafts)
  if (live === null) return null
  if (asScope(row.scope) !== "matter") return live
  if (typeof row.matterId !== "string") return null
  try {
    const matter = await loadMatterLabel(caller, row.matterId)
    return maxClassification(live, matter)
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null
    throw err
  }
}

async function sourceVisible(
  caller: Caller,
  row: DocumentData,
  drafts: Map<string, Classification | null> = new Map()
): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  const live = await foldLiveDraft(caller.firmId, row, drafts)
  if (live === null) return false
  if (!withinClearance(live, caller.clearanceLevel)) return false
  return scopeAllows(caller, row)
}

function presentSource(id: string, row: DocumentData): KnowledgeSourceView {
  const scope = asScope(row.scope)
  return {
    sourceId: id,
    title: typeof row.title === "string" ? row.title : "",
    kind: (SOURCE_KINDS as readonly string[]).includes(row.kind) ? row.kind : "paste",
    sourceType: (SOURCE_TYPES as readonly string[]).includes(row.sourceType) ? row.sourceType : "notes",
    classification: row.classification as Classification,
    scope: scope ?? "firm",
    matterId: typeof row.matterId === "string" ? row.matterId : null,
    draftId: typeof row.draftId === "string" ? row.draftId : null,
    moduleName: typeof row.moduleName === "string" ? row.moduleName : null,
    chunkCount: typeof row.chunkCount === "number" ? row.chunkCount : 0,
    status: (INJECTION_STATUSES as readonly string[]).includes(row.status) ? (row.status as InjectionStatus) : "failed",
    error: typeof row.error === "string" ? row.error : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

async function loadSource(caller: Caller, sourceId: string): Promise<{ id: string; row: DocumentData }> {
  if (!isSafeDocId(sourceId)) throw badQuery()
  const snap = await adminDb().collection(KNOWLEDGE_SOURCES).doc(sourceId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId) throw notFound()
  if (!(await sourceVisible(caller, row))) throw notFound()
  return { id: sourceId, row }
}

async function loadParentSource(sourceId: string, cache: Map<string, DocumentData | null>): Promise<DocumentData | null> {
  if (cache.has(sourceId)) return cache.get(sourceId) ?? null
  if (!isSafeDocId(sourceId)) {
    cache.set(sourceId, null)
    return null
  }
  const row = (await adminDb().collection(KNOWLEDGE_SOURCES).doc(sourceId).get()).data() ?? null
  if (cache.size >= PARENT_CACHE_CAP) cache.clear()
  cache.set(sourceId, row)
  return row
}

async function chunkVisible(
  caller: Caller,
  chunk: DocumentData,
  filterMatter: string | null,
  parents: Map<string, DocumentData | null>,
  drafts: Map<string, Classification | null>
): Promise<{ label: Classification; matterId: string | null; sourceId: string } | null> {
  if (chunk.firmId !== caller.firmId) return null
  if (hideUnlabelled(chunk)) return null
  const sourceId = typeof chunk.sourceId === "string" ? chunk.sourceId : ""
  if (!sourceId) return null
  const parent = await loadParentSource(sourceId, parents)
  if (!parent || parent.firmId !== caller.firmId) return null
  const chunkLabel = labelled(chunk.classification)
  if (chunkLabel === null) return null
  const parentLive = await foldLiveDraft(caller.firmId, parent, drafts)
  if (parentLive === null) return null
  const liveLabel = maxClassification(chunkLabel, parentLive)
  if (!withinClearance(liveLabel, caller.clearanceLevel)) return null
  if (!(await scopeAllows(caller, parent))) return null
  const parentMatter = typeof parent.matterId === "string" ? parent.matterId : null
  if (filterMatter !== null && parentMatter !== filterMatter) return null
  return { label: liveLabel, matterId: parentMatter, sourceId }
}

async function readDraftBody(caller: Caller, draftId: string): Promise<{
  text: string
  classification: Classification
  matterId: string
}> {
  let loaded: Awaited<ReturnType<typeof loadDraftForCaller>>
  try {
    loaded = await loadDraftForCaller(caller, draftId, "draft.read")
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
  const { draft } = loaded
  const version = typeof draft.currentVersion === "number" ? draft.currentVersion : 1
  const row = (await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()).data()
  if (!row || row.firmId !== caller.firmId || typeof row.body !== "string") throw notFound()
  const draftLabel = labelled(draft.classification)
  if (draftLabel === null) throw notFound()
  return {
    text: capText(row.body),
    classification: draftLabel,
    matterId: draft.matterId,
  }
}

function readPaste(data: Data): string {
  if (typeof data.text !== "string" || data.text.trim() === "") throw badQuery()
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

function indexErrorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.code.slice(0, 200)
  if (err instanceof Error) return err.message.slice(0, 200)
  return "index_failed"
}

async function markSourceFailed(
  ref: DocumentReference,
  uid: string,
  classification: Classification,
  err: unknown
): Promise<void> {
  await adminDb().runTransaction(async (tx) => {
    tx.update(ref, {
      ...sourcePatch([], "failed", indexErrorMessage(err), classification),
      updatedBy: uid,
    })
  })
}

async function indexSource(input: {
  firmId: string
  sourceId: string
  title: string
  sourceType: SourceType
  classification: Classification
  scope: KnowledgeScope
  matterId: string | null
  plainText: string
  priorChunkIds: readonly string[]
  priorClass: Classification | null
}): Promise<{ chunkIds: string[]; classification: Classification }> {
  const stored = neverLower(input.priorClass, input.classification)
  if (input.priorChunkIds.length > 0) await dropChunks(input.firmId, input.priorChunkIds)
  const chunks = chunkText(input.plainText)
  const chunkIds = await writeChunks({
    firmId: input.firmId,
    sourceId: input.sourceId,
    title: input.title,
    sourceType: input.sourceType,
    classification: stored,
    scope: input.scope,
    matterId: input.matterId,
    chunks,
  })
  return { chunkIds, classification: stored }
}

export const injectSourceOp: FirmOperation<{
  sourceId: string
  matterId: string | null
  classification: Classification
  chunkCount: number
  status: InjectionStatus
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "knowledge",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requireKnowledgeWrite(caller)
    const kind = parseKind(data.kind)
    const sourceType = parseSourceType(data.sourceType)
    const title = parseTitle(data.title)
    const supplied = parseLabel(data.classification)
    const resolved = resolveScopeAndMatter(data)
    let scope = resolved.scope
    const matterId = resolved.matterId
    const moduleName = typeof data.moduleName === "string" && data.moduleName.trim() !== "" ? data.moduleName.trim().slice(0, 120) : null
    const draftIdRaw = data.draftId
    await requireResearch(caller, matterId ?? undefined)
    let plainText = ""
    let fromDraft: Classification | null = null
    let boundMatter = matterId
    let draftId: string | null = null
    if (kind === "draft") {
      if (typeof draftIdRaw !== "string") throw badQuery()
      draftId = parseId(draftIdRaw)
      const draft = await readDraftBody(caller, draftId)
      plainText = draft.text
      fromDraft = draft.classification
      boundMatter = draft.matterId
      scope = "matter"
      if (matterId !== null && matterId !== draft.matterId) throw notFound()
    } else if (kind === "docx") {
      plainText = readDocx(data)
    } else {
      plainText = readPaste(data)
    }
    const labels: Classification[] = [supplied]
    if (fromDraft) labels.push(fromDraft)
    if (boundMatter) {
      recordOperationMatter(boundMatter)
      labels.push(await loadMatterLabel(caller, boundMatter))
    }
    const computed = maxClassification(...labels)
    if (!withinClearance(computed, caller.clearanceLevel)) throw notFound()
    audit.classification = computed
    audit.target = `${KNOWLEDGE_SOURCES}`
    const sourceId = knowledgeSourceId(caller.firmId, randomUUID())
    audit.target = `${KNOWLEDGE_SOURCES}/${sourceId}`
    const ref = adminDb().collection(KNOWLEDGE_SOURCES).doc(sourceId)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, {
        firmId: caller.firmId,
        title,
        kind,
        sourceType,
        classification: computed,
        scope,
        matterId: boundMatter,
        draftId,
        moduleName,
        plainText,
        chunkIds: [],
        chunkCount: 0,
        status: "indexing",
        error: null,
        createdBy: caller.uid,
        updatedBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    try {
      const indexed = await indexSource({
        firmId: caller.firmId,
        sourceId,
        title,
        sourceType,
        classification: computed,
        scope,
        matterId: boundMatter,
        plainText,
        priorChunkIds: [],
        priorClass: computed,
      })
      await adminDb().runTransaction(async (tx) => {
        tx.update(ref, {
          ...sourcePatch(indexed.chunkIds, "ready", null, indexed.classification),
          updatedBy: caller.uid,
        })
      })
      return {
        sourceId,
        matterId: boundMatter,
        classification: indexed.classification,
        chunkCount: indexed.chunkIds.length,
        status: "ready" as const,
      }
    } catch (err) {
      await markSourceFailed(ref, caller.uid, computed, err)
      return {
        sourceId,
        matterId: boundMatter,
        classification: computed,
        chunkCount: 0,
        status: "failed" as const,
      }
    }
  },
}

async function reindexFloor(
  caller: Caller,
  loaded: { id: string; row: DocumentData },
  priorClass: Classification,
  priorChunks: readonly string[]
): Promise<Classification> {
  let floor: Classification = priorClass
  for (const id of priorChunks) {
    const row = (await adminDb().collection(KNOWLEDGE_CHUNKS).doc(id).get()).data()
    if (!row || row.firmId !== caller.firmId) throw notFound()
    const label = labelled(row.classification)
    if (label === null) throw notFound()
    floor = maxClassification(floor, label)
  }
  const matterId = typeof loaded.row.matterId === "string" ? loaded.row.matterId : null
  if (asScope(loaded.row.scope) === "matter") {
    if (matterId === null) throw notFound()
    floor = neverLower(floor, await loadMatterLabel(caller, matterId))
  } else if (matterId !== null) {
    throw notFound()
  }
  const draftId = typeof loaded.row.draftId === "string" ? loaded.row.draftId : null
  if (draftId) {
    const live = await readDraftBody(caller, draftId)
    floor = neverLower(floor, live.classification)
  }
  return floor
}

export const reindexKnowledgeOp: FirmOperation<{
  sourceId: string
  matterId: string | null
  classification: Classification
  chunkCount: number
  status: InjectionStatus
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "knowledge",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requireKnowledgeWrite(caller)
    const sourceId = parseId(data.sourceId)
    const loaded = await loadSource(caller, sourceId)
    audit.target = `${KNOWLEDGE_SOURCES}/${sourceId}`
    const priorClass = labelled(loaded.row.classification)
    if (priorClass === null) throw notFound()
    const plainText = typeof loaded.row.plainText === "string" ? loaded.row.plainText : ""
    if (plainText.trim() === "") throw badQuery()
    const scope = asScope(loaded.row.scope)
    if (scope === null) throw notFound()
    const matterId = typeof loaded.row.matterId === "string" ? loaded.row.matterId : null
    await requireResearch(caller, matterId ?? undefined)
    const title = typeof loaded.row.title === "string" ? loaded.row.title : "source"
    const sourceType = (SOURCE_TYPES as readonly string[]).includes(loaded.row.sourceType)
      ? (loaded.row.sourceType as SourceType)
      : "notes"
    const priorChunks = Array.isArray(loaded.row.chunkIds)
      ? loaded.row.chunkIds.filter((id: unknown): id is string => typeof id === "string")
      : []
    const floor = await reindexFloor(caller, loaded, priorClass, priorChunks)
    if (!withinClearance(floor, caller.clearanceLevel)) throw notFound()
    audit.classification = floor
    const ref = adminDb().collection(KNOWLEDGE_SOURCES).doc(sourceId)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.update(ref, {
        status: "indexing",
        error: null,
        updatedBy: caller.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    try {
      const indexed = await indexSource({
        firmId: caller.firmId,
        sourceId,
        title,
        sourceType,
        classification: floor,
        scope,
        matterId,
        plainText,
        priorChunkIds: priorChunks,
        priorClass: floor,
      })
      await adminDb().runTransaction(async (tx) => {
        tx.update(ref, {
          ...sourcePatch(indexed.chunkIds, "ready", null, indexed.classification),
          updatedBy: caller.uid,
        })
      })
      return {
        sourceId,
        matterId,
        classification: indexed.classification,
        chunkCount: indexed.chunkIds.length,
        status: "ready" as const,
      }
    } catch (err) {
      await markSourceFailed(ref, caller.uid, floor, err)
      return {
        sourceId,
        matterId,
        classification: floor,
        chunkCount: 0,
        status: "failed" as const,
      }
    }
  },
}

export const listSourcesOp: FirmOperation<{ items: KnowledgeSourceView[] }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "knowledge",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requireResearch(caller, typeof data.matterId === "string" && data.matterId !== "" ? parseId(data.matterId) : undefined)
    const filterMatter = parseMatterId(data.matterId)
    if (filterMatter) await loadMatterLabel(caller, filterMatter)
    const { limit } = parsePage(data)
    audit.target = KNOWLEDGE_SOURCES
    const snaps = await adminDb().collection(KNOWLEDGE_SOURCES).where("firmId", "==", caller.firmId).limit(80).get()
    const ranked: Array<{ ms: number; id: string; view: KnowledgeSourceView }> = []
    const drafts = new Map<string, Classification | null>()
    for (const snap of snaps.docs) {
      const row = snap.data()
      if (!(await sourceVisible(caller, row, drafts))) continue
      if (filterMatter !== null && row.matterId !== filterMatter) continue
      const live = await effectiveSourceLabel(caller, row, drafts)
      if (live === null) continue
      ranked.push({
        ms: createdMs(row.createdAt),
        id: snap.id,
        view: { ...presentSource(snap.id, row), classification: live },
      })
    }
    ranked.sort((a, b) => b.ms - a.ms || b.id.localeCompare(a.id))
    await audit.allow()
    return { items: ranked.slice(0, limit).map((row) => row.view) }
  },
}

export const getInjectionStatusOp: FirmOperation<KnowledgeStatusView> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "knowledge",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requireResearch(caller, typeof data.matterId === "string" && data.matterId !== "" ? parseId(data.matterId) : undefined)
    const sourceId = parseId(data.sourceId)
    const loaded = await loadSource(caller, sourceId)
    if (typeof loaded.row.matterId === "string") await requireResearch(caller, loaded.row.matterId)
    const live = await effectiveSourceLabel(caller, loaded.row, new Map())
    if (live === null) throw notFound()
    if (!withinClearance(live, caller.clearanceLevel)) throw notFound()
    audit.target = `${KNOWLEDGE_SOURCES}/${sourceId}`
    audit.classification = live
    await audit.allow()
    return { ...presentSource(loaded.id, loaded.row), classification: live }
  },
}

function parseQuery(value: unknown): string {
  if (typeof value !== "string") throw badQuery()
  const q = value.trim()
  if (q.length < 2 || q.length > MAX_QUERY_CHARS || CONTROL.test(q)) throw badQuery()
  return q
}

export const searchKnowledgeOp: FirmOperation<{ items: KnowledgeHit[] }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "knowledge",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const q = parseQuery(data.q ?? data.query)
    const filterMatter = parseMatterId(data.matterId)
    await requireResearch(caller, filterMatter ?? undefined)
    if (filterMatter) await loadMatterLabel(caller, filterMatter)
    const terms = keywordsOf(q, MAX_QUERY_TERMS)
    audit.target = KNOWLEDGE_TERMS
    const scores = new Map<string, number>()
    for (const term of terms) {
      const snap = await adminDb().collection(KNOWLEDGE_TERMS).doc(knowledgeTermId(caller.firmId, term)).get()
      const row = snap.data()
      if (!row || row.firmId !== caller.firmId) continue
      const ids = Array.isArray(row.chunkIds) ? row.chunkIds.filter((id: unknown): id is string => typeof id === "string") : []
      for (const id of ids) scores.set(id, (scores.get(id) ?? 0) + 1)
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 80)
    const items: KnowledgeHit[] = []
    if (ranked.length > 0) {
      const refs = ranked.map(([id]) => adminDb().collection(KNOWLEDGE_CHUNKS).doc(id))
      const snaps = await adminDb().getAll(...refs)
      const seen = new Set<string>()
      const parents = new Map<string, DocumentData | null>()
      const drafts = new Map<string, Classification | null>()
      for (const snap of snaps) {
        const row = snap.data()
        if (!row) continue
        const visible = await chunkVisible(caller, row, filterMatter, parents, drafts)
        if (!visible) continue
        const text = typeof row.text === "string" ? row.text : ""
        const excerpt = markUnverifiedExcerpt(text.length > EXCERPT_CHARS ? text.slice(0, EXCERPT_CHARS) : text)
        if (seen.has(snap.id)) continue
        seen.add(snap.id)
        items.push({
          sourceId: visible.sourceId,
          chunkId: snap.id,
          title: typeof row.title === "string" ? row.title : "",
          excerpt,
          score: scores.get(snap.id) ?? 0,
          classification: visible.label,
          sourceType: (SOURCE_TYPES as readonly string[]).includes(row.sourceType) ? row.sourceType : "notes",
          matterId: visible.matterId,
          provenance: HIT_PROVENANCE,
          verification: HIT_VERIFICATION,
        })
        if (items.length >= MAX_SEARCH_HITS) break
      }
    }
    items.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
    await audit.allow()
    return { items: items.slice(0, MAX_SEARCH_HITS) }
  },
}
