/**
 * Module 17 Auto-Clerk Virtual Indexer HTTP ops.
 * First slice recomputes from submitted selections and stores nothing.
 * Download only. No court dispatch.
 */
import { FieldPath } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import { exportBytes, type ExportFormat } from "../../d4/contractMaker/exportBinary"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import { ocrTextId } from "../../p1/ocrCall"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import type { Data, FirmOperation } from "../../p5/common"
import {
  badBody,
  loadOcrDocument,
  notFound,
  parseId,
  requireOcrMatter,
  requireOcrRole,
} from "../ocr/access"
import {
  estimatePagesFromText,
  paginateBundle,
  renderIndexBody,
  type IndexKind,
  type PaginateItem,
} from "./paginate"

const LIST_CAP = 100
const MAX_ITEMS = 80
const MAX_PAGE_COUNT = 5000

const incomplete = () => new HttpError(400, "index_not_final")

function maxLabel(a: Classification, b: Classification): Classification {
  return rankOf(a) >= rankOf(b) ? a : b
}

function parseFormat(value: unknown): ExportFormat {
  if (value === "pdf" || value === "docx") return value
  throw badBody()
}

function parseBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (value === true || value === false) return value
  throw badBody()
}

function parsePageCount(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE_COUNT) throw badBody()
  return n
}

type Selection = {
  kind: IndexKind
  id: string
  pageCount: number | null
  confirmed: boolean
}

function parseItems(raw: unknown): Selection[] | null {
  if (raw === undefined) return null
  if (!Array.isArray(raw) || raw.length > MAX_ITEMS) throw badBody()
  const seen = new Set<string>()
  const items: Selection[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") throw badBody()
    const rec = row as Record<string, unknown>
    if (rec.kind !== "document" && rec.kind !== "draft") throw badBody()
    const id = parseId(rec.id, badBody())
    const key = `${rec.kind}:${id}`
    if (seen.has(key)) throw badBody()
    seen.add(key)
    items.push({
      kind: rec.kind,
      id,
      pageCount: parsePageCount(rec.pageCount),
      confirmed: rec.confirmed === true,
    })
  }
  return items
}

async function loadDraftItem(caller: Caller, matterId: string, draftId: string): Promise<{
  title: string
  body: string
  classification: Classification
}> {
  const snap = await adminDb().collection("drafts").doc(draftId).get()
  const draft = snap.data()
  if (!draft || draft.firmId !== caller.firmId || draft.matterId !== matterId) throw notFound()
  if (!isKnownClassification(draft.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(draft.classification)) throw notFound()
  const version = typeof draft.currentVersion === "number" && Number.isInteger(draft.currentVersion) ? draft.currentVersion : 0
  if (version < 1) throw notFound()
  const ver = (await adminDb().collection("draft_versions").doc(`${draftId}_${version}`).get()).data()
  if (!ver || ver.firmId !== caller.firmId || ver.draftId !== draftId) throw notFound()
  if (!isKnownClassification(ver.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(ver.classification)) throw notFound()
  const title = typeof ver.title === "string" && ver.title.trim() !== "" ? ver.title : typeof draft.title === "string" ? draft.title : draftId
  const body = typeof ver.body === "string" ? ver.body : ""
  return { title, body, classification: maxLabel(draft.classification, ver.classification) }
}

async function documentTitle(documentId: string, firmId: string, clearance: Classification, docLabel: Classification): Promise<string> {
  const data = (await adminDb().collection("document_vault_meta").doc(documentId).get()).data()
  if (!data || data.firmId !== firmId || rankOf(clearance) < rankOf(docLabel)) return documentId
  if (typeof data.title === "string" && data.title.trim() !== "") return data.title
  if (typeof data.filename === "string" && data.filename.trim() !== "") return data.filename
  return documentId
}

type OcrEstimate = {
  pages: number
  classification: Classification | null
}

async function readOcrEstimate(caller: Caller, documentId: string, contentHash: string): Promise<OcrEstimate> {
  const snap = await adminDb().collection("ocr_texts").doc(ocrTextId(caller.firmId, documentId, contentHash)).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.documentId !== documentId) return { pages: 1, classification: null }
  if (!isKnownClassification(row.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(row.classification)) throw notFound()
  const text = typeof row.text === "string" ? row.text : ""
  if (text.trim() === "") return { pages: 1, classification: row.classification }
  return { pages: estimatePagesFromText(documentId, text), classification: row.classification }
}

async function listDraftCandidate(
  caller: Caller,
  matterId: string,
  draftId: string,
  data: FirebaseFirestore.DocumentData
): Promise<Record<string, unknown> | null> {
  if (data.firmId !== caller.firmId || data.matterId !== matterId) return null
  if (!isKnownClassification(data.classification)) return null
  const version = typeof data.currentVersion === "number" && Number.isInteger(data.currentVersion) ? data.currentVersion : 0
  if (version < 1) return null
  const ver = (await adminDb().collection("draft_versions").doc(`${draftId}_${version}`).get()).data()
  if (!ver || ver.firmId !== caller.firmId || ver.draftId !== draftId) return null
  if (!isKnownClassification(ver.classification)) return null
  const classification = maxLabel(data.classification, ver.classification)
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) return null
  const title =
    typeof ver.title === "string" && ver.title.trim() !== ""
      ? ver.title
      : typeof data.title === "string"
        ? data.title
        : draftId
  return {
    kind: "draft",
    id: draftId,
    title,
    classification,
    vaultHref: `/practice/matters/${matterId}/drafts/${encodeURIComponent(draftId)}`,
  }
}

async function resolveItem(caller: Caller, matterId: string, selection: Selection): Promise<PaginateItem> {
  if (selection.kind === "document") {
    const doc = await loadOcrDocument(caller, selection.id)
    if (doc.matterId !== matterId) throw notFound()
    const title = await documentTitle(doc.id, caller.firmId, caller.clearanceLevel, doc.classification)
    const ocr = await readOcrEstimate(caller, doc.id, doc.contentHash)
    const classification = ocr.classification ? maxLabel(doc.classification, ocr.classification) : doc.classification
    if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
    const confirmed = selection.confirmed && selection.pageCount !== null
    const pageCount = confirmed ? selection.pageCount! : selection.pageCount ?? ocr.pages
    return {
      kind: "document",
      id: doc.id,
      title,
      pageCount,
      estimated: !confirmed,
      confirmed,
      classification,
      vaultHref: `/practice/matters/${matterId}/vault?documentId=${encodeURIComponent(doc.id)}`,
    }
  }
  const draft = await loadDraftItem(caller, matterId, selection.id)
  const estimatedPages = estimatePagesFromText(draft.title, draft.body)
  const confirmed = selection.confirmed && selection.pageCount !== null
  const pageCount = confirmed ? selection.pageCount! : selection.pageCount ?? estimatedPages
  return {
    kind: "draft",
    id: selection.id,
    title: draft.title,
    pageCount,
    estimated: !confirmed,
    confirmed,
    classification: draft.classification,
    vaultHref: `/practice/matters/${matterId}/drafts/${encodeURIComponent(selection.id)}`,
  }
}

async function listCandidates(caller: Caller, matterId: string): Promise<Array<Record<string, unknown>>> {
  const docs = await adminDb()
    .collection("documents")
    .where("firmId", "==", caller.firmId)
    .where("matterId", "==", matterId)
    .orderBy(FieldPath.documentId())
    .limit(LIST_CAP)
    .get()
  const drafts = await adminDb()
    .collection("drafts")
    .where("firmId", "==", caller.firmId)
    .where("matterId", "==", matterId)
    .orderBy("updatedAt", "desc")
    .orderBy(FieldPath.documentId(), "desc")
    .limit(LIST_CAP)
    .get()
  const items: Array<Record<string, unknown>> = []
  for (const row of docs.docs) {
    const data = row.data()
    if (data.firmId !== caller.firmId || isRetiredDocumentRow(data)) continue
    if (!isKnownClassification(data.classification)) continue
    if (rankOf(caller.clearanceLevel) < rankOf(data.classification)) continue
    const contentHash = typeof data.contentHash === "string" ? data.contentHash : ""
    let classification = data.classification
    if (/^[0-9a-f]{64}$/.test(contentHash)) {
      const ocrSnap = await adminDb().collection("ocr_texts").doc(ocrTextId(caller.firmId, row.id, contentHash)).get()
      const ocr = ocrSnap.data()
      if (ocr && ocr.firmId === caller.firmId && ocr.documentId === row.id) {
        if (!isKnownClassification(ocr.classification)) continue
        classification = maxLabel(classification, ocr.classification)
      }
    }
    if (rankOf(caller.clearanceLevel) < rankOf(classification)) continue
    const title = await documentTitle(row.id, caller.firmId, caller.clearanceLevel, classification)
    items.push({
      kind: "document",
      id: row.id,
      title,
      classification,
      vaultHref: `/practice/matters/${matterId}/vault?documentId=${encodeURIComponent(row.id)}`,
    })
  }
  for (const row of drafts.docs) {
    const candidate = await listDraftCandidate(caller, matterId, row.id, row.data())
    if (candidate) items.push(candidate)
  }
  return items
}

async function buildIndex(caller: Caller, data: Data, auditClassification: { classification: Classification }) {
  requireOcrRole(caller)
  const matterId = parseId(data.matterId, badBody())
  const matterLabel = await requireOcrMatter(caller, matterId)
  const oddAnnexureStart = parseBool(data.oddAnnexureStart, false)
  const asFinal = parseBool(data.asFinal, false)
  const selections = parseItems(data.items)
  const candidates = await listCandidates(caller, matterId)
  if (selections === null || selections.length === 0) {
    if (asFinal) throw incomplete()
    auditClassification.classification = matterLabel
    return {
      matterId,
      classification: matterLabel,
      status: "working" as const,
      stored: false,
      filed: false,
      transmitted: false,
      oddAnnexureStart,
      candidates,
      rows: [],
      totalPages: 0,
      incomplete: true,
    }
  }
  const resolved: PaginateItem[] = []
  let classification = matterLabel
  for (const selection of selections) {
    const item = await resolveItem(caller, matterId, selection)
    classification = maxLabel(classification, item.classification)
    resolved.push(item)
  }
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const paged = paginateBundle(resolved, { oddAnnexureStart })
  if (asFinal && paged.incomplete) throw incomplete()
  const status = asFinal && !paged.incomplete ? ("final" as const) : ("working" as const)
  auditClassification.classification = classification
  return {
    matterId,
    classification,
    status,
    stored: false,
    filed: false,
    transmitted: false,
    oddAnnexureStart,
    candidates,
    rows: paged.rows,
    totalPages: paged.totalPages,
    incomplete: paged.incomplete,
    body: renderIndexBody({
      matterId,
      classification,
      status,
      oddAnnexureStart,
      rows: paged.rows,
      totalPages: paged.totalPages,
    }),
  }
}

export const buildMatterIndexOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const built = await buildIndex(caller, data, audit)
    await audit.allow()
    return built
  },
}

export const refreshIndexOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const built = await buildIndex(caller, data, audit)
    await audit.allow()
    return built
  },
}

export const exportIndexOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const format = parseFormat(data.format)
    const built = await buildIndex(caller, data, audit)
    if (!Array.isArray(built.rows) || built.rows.length === 0) throw badBody()
    const title = `Matter index ${matterId}`
    const body = typeof built.body === "string" ? built.body : ""
    const exported = exportBytes(format, title, body)
    await audit.allow()
    return {
      matterId,
      classification: built.classification,
      status: built.status,
      filename:
        built.status === "working"
          ? `matter-index-${matterId}-working.${exported.extension}`
          : `matter-index-${matterId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      format,
      stored: false,
      filed: false,
      transmitted: false,
    }
  },
}
