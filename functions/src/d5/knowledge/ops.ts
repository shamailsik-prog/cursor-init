/**
 * Module 16 Knowledge Injection HTTP ops.
 * User-supplied paste, DOCX, or a readable draft. Keyword index only.
 * No URL fetch (OR-4). No embeddings. No provider keys.
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { docxPlainText } from "@/platform/d3/docxText"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../../d4/drafts"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { parsePage } from "../../d1/pagination"
import { loadMatterLabel, notFound, parseId, requireResearch, withinClearance, badQuery } from "../compendium/access"
import { chunkText, keywordsOf } from "./chunk"
import { maxClassification, neverLower } from "./classify"
import { dropChunks, sourcePatch, writeChunks } from "./indexWrite"
import { knowledgeSourceId, knowledgeTermId } from "./ids"
import {
  EXCERPT_CHARS,
  INJECTION_STATUSES,
  KNOWLEDGE_CHUNKS,
  KNOWLEDGE_SOURCES,
  KNOWLEDGE_TERMS,
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  MAX_SEARCH_HITS,
  MAX_SOURCE_CHARS,
  SOURCE_KINDS,
  SOURCE_TYPES,
  type InjectionStatus,
  type KnowledgeHit,
  type KnowledgeSourceView,
  type KnowledgeStatusView,
  type SourceKind,
  type SourceType,
} from "./types"

const FETCH_FIELDS = ["url", "href", "sourceUrl", "fetchUrl", "pageUrl", "remoteUrl"] as const
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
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

function capText(text: string): string {
  return text.length > MAX_SOURCE_CHARS ? text.slice(0, MAX_SOURCE_CHARS) : text
}

function labelled(value: unknown): Classification | null {
  return isKnownClassification(value) ? value : null
}

function hideUnlabelled(row: DocumentData): boolean {
  return labelled(row.classification) === null
}

async function memberOf(caller: Caller, matterId: string): Promise<boolean> {
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  return snap.exists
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

async function sourceVisible(caller: Caller, row: DocumentData): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  if (hideUnlabelled(row)) return false
  const label = row.classification as Classification
  if (!withinClearance(label, caller.clearanceLevel)) return false
  if (row.matterId == null) return true
  if (typeof row.matterId !== "string") return false
  if (!(await memberOf(caller, row.matterId))) return false
  return matterVisible(caller, row.matterId)
}

function presentSource(id: string, row: DocumentData): KnowledgeSourceView {
  return {
    sourceId: id,
    title: typeof row.title === "string" ? row.title : "",
    kind: (SOURCE_KINDS as readonly string[]).includes(row.kind) ? row.kind : "paste",
    sourceType: (SOURCE_TYPES as readonly string[]).includes(row.sourceType) ? row.sourceType : "notes",
    classification: row.classification as Classification,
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

async function indexSource(input: {
  firmId: string
  sourceId: string
  title: string
  sourceType: SourceType
  classification: Classification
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
    const kind = parseKind(data.kind)
    const sourceType = parseSourceType(data.sourceType)
    const title = parseTitle(data.title)
    const supplied = parseLabel(data.classification)
    const matterId = parseMatterId(data.matterId)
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
    const indexed = await indexSource({
      firmId: caller.firmId,
      sourceId,
      title,
      sourceType,
      classification: computed,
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
  },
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
    const sourceId = parseId(data.sourceId)
    const loaded = await loadSource(caller, sourceId)
    audit.target = `${KNOWLEDGE_SOURCES}/${sourceId}`
    const priorClass = labelled(loaded.row.classification)
    if (priorClass === null) throw notFound()
    const plainText = typeof loaded.row.plainText === "string" ? loaded.row.plainText : ""
    if (plainText.trim() === "") throw badQuery()
    const matterId = typeof loaded.row.matterId === "string" ? loaded.row.matterId : null
    await requireResearch(caller, matterId ?? undefined)
    if (matterId) await loadMatterLabel(caller, matterId)
    const title = typeof loaded.row.title === "string" ? loaded.row.title : "source"
    const sourceType = (SOURCE_TYPES as readonly string[]).includes(loaded.row.sourceType)
      ? (loaded.row.sourceType as SourceType)
      : "notes"
    const priorChunks = Array.isArray(loaded.row.chunkIds)
      ? loaded.row.chunkIds.filter((id: unknown): id is string => typeof id === "string")
      : []
    let chunkFloor: Classification | null = null
    for (const id of priorChunks) {
      const row = (await adminDb().collection(KNOWLEDGE_CHUNKS).doc(id).get()).data()
      if (!row || row.firmId !== caller.firmId) continue
      const label = labelled(row.classification)
      if (label === null) continue
      chunkFloor = chunkFloor === null ? label : maxClassification(chunkFloor, label)
    }
    const floor = neverLower(priorClass, chunkFloor ?? priorClass)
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
    const indexed = await indexSource({
      firmId: caller.firmId,
      sourceId,
      title,
      sourceType,
      classification: floor,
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
    parsePage(data)
    audit.target = KNOWLEDGE_SOURCES
    const snaps = await adminDb().collection(KNOWLEDGE_SOURCES).where("firmId", "==", caller.firmId).limit(80).get()
    const items: KnowledgeSourceView[] = []
    for (const snap of snaps.docs) {
      const row = snap.data()
      if (!(await sourceVisible(caller, row))) continue
      if (filterMatter !== null && row.matterId !== filterMatter) continue
      items.push(presentSource(snap.id, row))
    }
    await audit.allow()
    return { items }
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
    const sourceId = parseId(data.sourceId)
    const loaded = await loadSource(caller, sourceId)
    audit.target = `${KNOWLEDGE_SOURCES}/${sourceId}`
    audit.classification = loaded.row.classification as Classification
    await audit.allow()
    return presentSource(loaded.id, loaded.row)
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
      for (const snap of snaps) {
        const row = snap.data()
        if (!row || row.firmId !== caller.firmId) continue
        if (hideUnlabelled(row)) continue
        const label = row.classification as Classification
        if (!withinClearance(label, caller.clearanceLevel)) continue
        if (typeof row.matterId === "string") {
          if (!(await memberOf(caller, row.matterId))) continue
          if (!(await matterVisible(caller, row.matterId))) continue
          if (filterMatter !== null && row.matterId !== filterMatter) continue
        } else if (filterMatter !== null) {
          continue
        }
        const text = typeof row.text === "string" ? row.text : ""
        const excerpt = text.length > EXCERPT_CHARS ? text.slice(0, EXCERPT_CHARS) : text
        if (seen.has(snap.id)) continue
        seen.add(snap.id)
        items.push({
          sourceId: typeof row.sourceId === "string" ? row.sourceId : "",
          chunkId: snap.id,
          title: typeof row.title === "string" ? row.title : "",
          excerpt,
          score: scores.get(snap.id) ?? 0,
          classification: label,
          sourceType: (SOURCE_TYPES as readonly string[]).includes(row.sourceType) ? row.sourceType : "notes",
          matterId: typeof row.matterId === "string" ? row.matterId : null,
        })
        if (items.length >= MAX_SEARCH_HITS) break
      }
    }
    items.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
    await audit.allow()
    return { items: items.slice(0, MAX_SEARCH_HITS) }
  },
}
