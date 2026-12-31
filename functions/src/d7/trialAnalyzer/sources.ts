/**
 * Load matter documents and drafts the caller may read for a Trial Brief.
 * Reuses OCR access helpers and draft loaders. Does not run OCR or split bundles.
 */
import { createHash } from "node:crypto"
import { FieldPath } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../../d4/drafts"
import { HttpError } from "../../http/errors"
import { ocrTextId } from "../../p1/ocrCall"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import {
  loadOcrDocument,
  notFound,
  requireOcrMatter,
  requireOcrRole,
} from "../../d3/ocr/access"
import { ocrUnavailableReason, publishedLawyerOcrText, summarizeLawyerOcr, type LawyerOcrJobLike } from "../../d3/ocr/status"
import type { ReadableSource } from "./extract"
import { unreadItem } from "./extract"
import { SOURCE_KINDS, type TrialSourceKind, type TrialUnreadItem } from "./types"

const LIST_CAP = 100
const MAX_TRANSCRIPTION = 20_000

export type TrialSelection = {
  kind: TrialSourceKind
  id: string
  confirmedPage: number | null
  transcription: string | null
}

export type LoadedTrialSource = {
  kind: TrialSourceKind
  id: string
  title: string
  classification: Classification
  fingerprint: string
  confirmedPage: number | null
  readable: ReadableSource | null
  unread: TrialUnreadItem | null
  needsTranscription: boolean
}

function maxLabel(a: Classification, b: Classification): Classification {
  return rankOf(a) >= rankOf(b) ? a : b
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function parseKind(value: unknown): TrialSourceKind {
  if (typeof value !== "string" || !(SOURCE_KINDS as readonly string[]).includes(value)) {
    throw new HttpError(400, "invalid_body")
  }
  return value as TrialSourceKind
}

export function parseConfirmedPage(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1 || n > 5000) throw new HttpError(400, "invalid_body")
  return n
}

export function parseTranscription(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string") throw new HttpError(400, "invalid_body")
  if (value.length > MAX_TRANSCRIPTION) throw new HttpError(400, "invalid_body")
  return value
}

async function documentTitle(documentId: string, firmId: string): Promise<string> {
  const data = (await adminDb().collection("document_vault_meta").doc(documentId).get()).data()
  if (!data || data.firmId !== firmId) return documentId
  if (typeof data.title === "string" && data.title.trim() !== "") return data.title
  if (typeof data.filename === "string" && data.filename.trim() !== "") return data.filename
  return documentId
}

async function listOcrJobs(firmId: string, documentId: string): Promise<LawyerOcrJobLike[]> {
  const snap = await adminDb().collection("jobs").where("documentId", "==", documentId).limit(80).get()
  return snap.docs.flatMap((row) => {
    const data = row.data()
    if (data.firmId !== firmId) return []
    return [
      {
        jobType: typeof data.jobType === "string" ? data.jobType : "",
        engine: data.engine,
        ocrStatus: typeof data.ocrStatus === "string" ? data.ocrStatus : null,
        ocrFailureCode: typeof data.ocrFailureCode === "string" ? data.ocrFailureCode : null,
      },
    ]
  })
}

async function memberActive(caller: Caller, matterId: string): Promise<void> {
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) throw notFound()
  const row = snap.data()
  // Canonical membership writers omit `active`. Missing means active.
  // Deny only when the field is present and is not boolean true.
  if (row && Object.prototype.hasOwnProperty.call(row, "active") && row.active !== true) throw notFound()
}

export async function requireTrialMatter(caller: Caller, matterId: string): Promise<Classification> {
  requireOcrRole(caller)
  const label = await requireOcrMatter(caller, matterId)
  await memberActive(caller, matterId)
  return label
}

async function loadDocumentSource(
  caller: Caller,
  matterId: string,
  selection: TrialSelection
): Promise<LoadedTrialSource> {
  const doc = await loadOcrDocument(caller, selection.id)
  if (doc.matterId !== matterId) throw notFound()
  const title = await documentTitle(doc.id, caller.firmId)
  const ocrId = ocrTextId(caller.firmId, doc.id, doc.contentHash)
  const ocrSnap = await adminDb().collection("ocr_texts").doc(ocrId).get()
  const ocr = ocrSnap.data()
  let classification = doc.classification
  let storedText = ""
  let lowConfidence = true
  let mimeType = doc.mimeType
  if (ocr && ocr.firmId === caller.firmId && ocr.documentId === doc.id) {
    if (!isKnownClassification(ocr.classification)) throw notFound()
    if (rankOf(caller.clearanceLevel) < rankOf(ocr.classification)) throw notFound()
    classification = maxLabel(classification, ocr.classification)
    storedText = typeof ocr.text === "string" ? ocr.text : ""
    lowConfidence = ocr.lowConfidence === true
    if (typeof ocr.mimeType === "string" && ocr.mimeType !== "") mimeType = ocr.mimeType
  }
  const jobs = await listOcrJobs(caller.firmId, doc.id)
  const summary = summarizeLawyerOcr(jobs)
  const unavailable = ocrUnavailableReason({
    mimeType,
    lowConfidence: ocr ? lowConfidence : true,
    text: storedText,
    status: summary.ocrStatus,
    reason: summary.reason,
  })
  const published = publishedLawyerOcrText(unavailable, storedText)
  const transcription = selection.transcription
  const fromTranscription = Boolean(transcription && transcription.trim() !== "")
  const text = fromTranscription ? transcription! : published && published.trim() !== "" ? published : ""
  const fingerprint = sha(
    ["document", doc.id, doc.contentHash, classification, text, String(selection.confirmedPage ?? "")].join("\0")
  )
  if (text.trim() === "") {
    return {
      kind: "document",
      id: doc.id,
      title,
      classification,
      fingerprint,
      confirmedPage: selection.confirmedPage,
      readable: null,
      unread: unreadItem("document", doc.id, title),
      needsTranscription: true,
    }
  }
  return {
    kind: "document",
    id: doc.id,
    title,
    classification,
    fingerprint,
    confirmedPage: selection.confirmedPage,
    readable: {
      kind: "document",
      id: doc.id,
      title,
      text,
      confirmedPage: selection.confirmedPage,
      ...(fromTranscription ? { citedAs: "transcription" as const } : {}),
    },
    unread: null,
    needsTranscription: published === null || published.trim() === "",
  }
}

async function loadDraftSource(caller: Caller, matterId: string, selection: TrialSelection): Promise<LoadedTrialSource> {
  let loaded
  try {
    loaded = await loadDraftForCaller(caller, selection.id, "draft.read")
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
  const draft = loaded.draft
  if (draft.matterId !== matterId) throw notFound()
  if (!isKnownClassification(draft.classification)) throw notFound()
  const version = typeof draft.currentVersion === "number" && Number.isInteger(draft.currentVersion) ? draft.currentVersion : 0
  if (version < 1) throw notFound()
  const ver = (await adminDb().collection("draft_versions").doc(versionId(selection.id, version)).get()).data()
  if (!ver || ver.firmId !== caller.firmId || ver.draftId !== selection.id) throw notFound()
  if (!isKnownClassification(ver.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(ver.classification)) throw notFound()
  const classification = maxLabel(draft.classification, ver.classification)
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const title =
    typeof ver.title === "string" && ver.title.trim() !== ""
      ? ver.title
      : typeof draft.title === "string"
        ? draft.title
        : selection.id
  const body = typeof ver.body === "string" ? ver.body : ""
  const transcription = selection.transcription
  const fromTranscription = Boolean(transcription && transcription.trim() !== "")
  const text = fromTranscription ? transcription! : body
  const fingerprint = sha(["draft", selection.id, String(version), classification, text, String(selection.confirmedPage ?? "")].join("\0"))
  if (text.trim() === "") {
    return {
      kind: "draft",
      id: selection.id,
      title,
      classification,
      fingerprint,
      confirmedPage: selection.confirmedPage,
      readable: null,
      unread: unreadItem("draft", selection.id, title),
      needsTranscription: true,
    }
  }
  return {
    kind: "draft",
    id: selection.id,
    title,
    classification,
    fingerprint,
    confirmedPage: selection.confirmedPage,
    readable: {
      kind: "draft",
      id: selection.id,
      title,
      text,
      confirmedPage: selection.confirmedPage,
      ...(fromTranscription ? { citedAs: "transcription" as const } : {}),
    },
    unread: null,
    needsTranscription: body.trim() === "",
  }
}

export async function loadSelectedSource(
  caller: Caller,
  matterId: string,
  selection: TrialSelection
): Promise<LoadedTrialSource> {
  if (selection.kind === "document") return loadDocumentSource(caller, matterId, selection)
  return loadDraftSource(caller, matterId, selection)
}

export async function listTrialCandidates(caller: Caller, matterId: string): Promise<Array<Record<string, unknown>>> {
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
    try {
      const loaded = await loadDocumentSource(caller, matterId, {
        kind: "document",
        id: row.id,
        confirmedPage: null,
        transcription: null,
      })
      if (rankOf(caller.clearanceLevel) < rankOf(loaded.classification)) continue
      items.push({
        kind: "document",
        id: loaded.id,
        title: loaded.title,
        classification: loaded.classification,
        needsTranscription: loaded.needsTranscription,
        unread: loaded.unread !== null,
      })
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) continue
      throw err
    }
  }
  for (const row of drafts.docs) {
    try {
      const loaded = await loadDraftSource(caller, matterId, {
        kind: "draft",
        id: row.id,
        confirmedPage: null,
        transcription: null,
      })
      items.push({
        kind: "draft",
        id: loaded.id,
        title: loaded.title,
        classification: loaded.classification,
        needsTranscription: loaded.needsTranscription,
        unread: loaded.unread !== null,
      })
    } catch (err) {
      if (err instanceof HttpError && (err.status === 403 || err.status === 404)) continue
      throw err
    }
  }
  return items
}

export function aggregateLabels(matter: Classification, sources: readonly LoadedTrialSource[]): Classification {
  let best = matter
  for (const source of sources) best = maxLabel(best, source.classification)
  return best
}

export function neverLower(prior: unknown, next: Classification): Classification {
  if (!isKnownClassification(prior)) return next
  return rankOf(prior) >= rankOf(next) ? prior : next
}
