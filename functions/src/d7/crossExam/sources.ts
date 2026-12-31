/**
 * Load OCR documents and drafts for L11.3. Live labels are folded. Unreadable
 * sources are reported as unread. Never invents extracted text.
 */

import { FieldPath } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../../d4/drafts"
import { HttpError } from "../../http/errors"
import { badBody, clearedForOcr, loadOcrDocument, notFound, requireOcrMatter } from "../../d3/ocr/access"
import { ocrUnavailableReason, publishedLawyerOcrText } from "../../d3/ocr/status"
import { ocrTextId } from "../../p1/ocrCall"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import type { LineQuote, LoadedSource, SourceKind, SourceRef, UnreadReport } from "./types"

const LIST_CAP = 100
const MAX_LINES = 4000

export function maxLabel(a: Classification, b: Classification): Classification {
  return rankOf(a) >= rankOf(b) ? a : b
}

function toLines(text: string): LineQuote[] {
  const raw = text.split(/\r?\n/)
  const lines: LineQuote[] = []
  for (let i = 0; i < raw.length && lines.length < MAX_LINES; i++) {
    const textLine = raw[i] ?? ""
    if (textLine.trim() === "") continue
    lines.push({ line: i + 1, text: textLine.slice(0, 2000) })
  }
  return lines
}

async function documentTitle(documentId: string, firmId: string, clearance: Classification, docLabel: Classification): Promise<string> {
  const data = (await adminDb().collection("document_vault_meta").doc(documentId).get()).data()
  if (!data || data.firmId !== firmId || rankOf(clearance) < rankOf(docLabel)) return documentId
  if (typeof data.title === "string" && data.title.trim() !== "") return data.title
  if (typeof data.filename === "string" && data.filename.trim() !== "") return data.filename
  return documentId
}

async function loadOcrText(
  caller: Caller,
  documentId: string,
  contentHash: string,
  mimeType: string,
  documentLabel: Classification
): Promise<{ text: string | null; classification: Classification | null; unreadReason: string | null }> {
  const snap = await adminDb().collection("ocr_texts").doc(ocrTextId(caller.firmId, documentId, contentHash)).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.documentId !== documentId) {
    return { text: null, classification: null, unreadReason: "unread" }
  }
  if (!isKnownClassification(row.classification)) throw notFound()
  if (!clearedForOcr(caller, row.classification, documentLabel)) throw notFound()
  const stored = typeof row.text === "string" ? row.text : ""
  const unavailable = ocrUnavailableReason({
    mimeType: typeof row.mimeType === "string" && row.mimeType !== "" ? row.mimeType : mimeType,
    lowConfidence: row.lowConfidence === true,
    text: stored,
    status: "done",
    reason: null,
  })
  const text = publishedLawyerOcrText(unavailable, stored)
  if (text === null || text.trim() === "") {
    return { text: null, classification: row.classification, unreadReason: unavailable ?? "unread" }
  }
  return { text, classification: row.classification, unreadReason: null }
}

export async function loadDocumentSource(
  caller: Caller,
  matterId: string,
  ref: SourceRef,
  matterLabel: Classification
): Promise<LoadedSource> {
  const doc = await loadOcrDocument(caller, ref.id)
  if (doc.matterId !== matterId) throw notFound()
  const title = await documentTitle(doc.id, caller.firmId, caller.clearanceLevel, doc.classification)
  const ocr = await loadOcrText(caller, doc.id, doc.contentHash, doc.mimeType, doc.classification)
  const classification = maxLabel(matterLabel, ocr.classification ? maxLabel(doc.classification, ocr.classification) : doc.classification)
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const unread = ocr.text === null
  return {
    kind: "document",
    id: doc.id,
    title,
    classification,
    unread,
    unreadReason: unread ? (ocr.unreadReason ?? "unread") : null,
    lines: unread ? [] : toLines(ocr.text!),
    page: ref.pageConfirmed === true ? ref.page : null,
    pageConfirmed: ref.pageConfirmed === true,
    vaultHref: `/practice/matters/${matterId}/vault?documentId=${encodeURIComponent(doc.id)}`,
  }
}

export async function loadDraftSource(
  caller: Caller,
  matterId: string,
  ref: SourceRef,
  matterLabel: Classification
): Promise<LoadedSource> {
  const row = (await adminDb().collection("drafts").doc(ref.id).get()).data()
  if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) throw notFound()
  let draft: Awaited<ReturnType<typeof loadDraftForCaller>>["draft"]
  try {
    const loaded = await loadDraftForCaller(caller, ref.id, "draft.read")
    draft = loaded.draft
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
  if (draft.matterId !== matterId) throw notFound()
  if (!isKnownClassification(draft.classification)) throw notFound()
  const version = typeof draft.currentVersion === "number" && Number.isInteger(draft.currentVersion) ? draft.currentVersion : 0
  if (version < 1) throw notFound()
  const ver = (await adminDb().collection("draft_versions").doc(versionId(ref.id, version)).get()).data()
  if (!ver || ver.firmId !== caller.firmId || ver.draftId !== ref.id) throw notFound()
  if (!isKnownClassification(ver.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(ver.classification)) throw notFound()
  const classification = maxLabel(matterLabel, maxLabel(draft.classification, ver.classification))
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const title =
    typeof ver.title === "string" && ver.title.trim() !== ""
      ? ver.title
      : typeof draft.title === "string" && draft.title.trim() !== ""
        ? draft.title
        : ref.id
  const body = typeof ver.body === "string" ? ver.body : ""
  const unread = body.trim() === ""
  return {
    kind: "draft",
    id: ref.id,
    title,
    classification,
    unread,
    unreadReason: unread ? "unread" : null,
    lines: unread ? [] : toLines(body),
    page: ref.pageConfirmed === true ? ref.page : null,
    pageConfirmed: ref.pageConfirmed === true,
    vaultHref: `/practice/matters/${matterId}/drafts/${encodeURIComponent(ref.id)}`,
  }
}

export async function loadSource(
  caller: Caller,
  matterId: string,
  ref: SourceRef,
  matterLabel: Classification
): Promise<LoadedSource> {
  if (ref.kind === "document") return loadDocumentSource(caller, matterId, ref, matterLabel)
  return loadDraftSource(caller, matterId, ref, matterLabel)
}

export async function listCandidates(
  caller: Caller,
  matterId: string,
  matterLabel: Classification
): Promise<Array<Record<string, unknown>>> {
  await requireOcrMatter(caller, matterId)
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
    classification = maxLabel(matterLabel, classification)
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
    const data = row.data()
    if (data.firmId !== caller.firmId || data.matterId !== matterId) continue
    if (!isKnownClassification(data.classification)) continue
    const version = typeof data.currentVersion === "number" && Number.isInteger(data.currentVersion) ? data.currentVersion : 0
    if (version < 1) continue
    const ver = (await adminDb().collection("draft_versions").doc(versionId(row.id, version)).get()).data()
    if (!ver || ver.firmId !== caller.firmId || ver.draftId !== row.id) continue
    if (!isKnownClassification(ver.classification)) continue
    const classification = maxLabel(matterLabel, maxLabel(data.classification, ver.classification))
    if (rankOf(caller.clearanceLevel) < rankOf(classification)) continue
    const title =
      typeof ver.title === "string" && ver.title.trim() !== ""
        ? ver.title
        : typeof data.title === "string" && data.title.trim() !== ""
          ? data.title
          : row.id
    items.push({
      kind: "draft",
      id: row.id,
      title,
      classification,
      vaultHref: `/practice/matters/${matterId}/drafts/${encodeURIComponent(row.id)}`,
    })
  }
  return items
}

export function unreadReports(sources: readonly LoadedSource[]): UnreadReport[] {
  return sources
    .filter((s) => s.unread)
    .map((s) => ({ kind: s.kind as SourceKind, id: s.id, title: s.title, reason: s.unreadReason ?? "unread" }))
}

export function isSourceKind(value: unknown): value is SourceKind {
  return value === "document" || value === "draft"
}

export function parseSourceRef(row: unknown): SourceRef {
  if (row === null || typeof row !== "object") throw badBody()
  const rec = row as Record<string, unknown>
  if (!isSourceKind(rec.kind) || !isSafeDocId(rec.id)) throw badBody()
  let page: number | null = null
  if (rec.page !== undefined && rec.page !== null && rec.page !== "") {
    const n = typeof rec.page === "number" ? rec.page : typeof rec.page === "string" && /^\d{1,5}$/.test(rec.page) ? Number(rec.page) : NaN
    if (!Number.isInteger(n) || n < 1) throw badBody()
    page = n
  }
  return {
    kind: rec.kind,
    id: rec.id,
    page,
    pageConfirmed: rec.pageConfirmed === true,
  }
}
