/**
 * Load third-party contract text from pasted text, an upload, the vault, or an
 * assembled Module 25 contract. PDF bytes use OCR text when present, else the
 * local printable-run extractor (the same deterministic engine as F04).
 */

import { docxPlainText } from "@/platform/d3/docxText"
import { getImmutableDocumentObject } from "@/platform/documents/documentObjectStore"
import { newStore } from "@/platform/spine/store"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import { viewerKind } from "@/platform/d3/vaultModel"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { DeterministicLocalOcrEngine } from "../../p1/ocrEngine"
import { ocrTextId } from "../../p1/ocrCall"
import type { ReviewSource, ReviewSourceKind } from "./types"

const MAX_SOURCE_BYTES = 900_000
const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

/** Upload MIME types that must never be treated as a contract instrument. */
export const EXECUTABLE_UPLOAD_MIME = new Set([
  "application/x-msdownload",
  "application/x-msdos-program",
  "application/x-executable",
  "application/x-dosexec",
  "application/vnd.microsoft.portable-executable",
  "application/x-sh",
  "application/x-bat",
  "application/x-csh",
  "application/javascript",
  "application/x-javascript",
  "text/javascript",
])

export function assertSafeReviewUpload(mimeType: string): void {
  const mime = mimeType.split(";")[0]!.trim().toLowerCase()
  if (EXECUTABLE_UPLOAD_MIME.has(mime)) throw new HttpError(415, "unsupported_media_type")
}
const hashStore = newStore()
const localOcr = new DeterministicLocalOcrEngine()

export type LoadedSource = {
  text: string
  source: ReviewSource
  /** Strictest known label of the vault document, OCR row, or Module 25 contract; null for paste/upload. */
  classification: Classification | null
}

function strictestLabel(...raw: unknown[]): Classification | null {
  const labels = raw.filter(isKnownClassification)
  if (labels.length === 0) return null
  return labels.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a))
}

function withSourceLabel(loaded: LoadedSource, ...raw: unknown[]): LoadedSource {
  return { ...loaded, classification: strictestLabel(loaded.classification, ...raw) }
}

function cap(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= MAX_SOURCE_BYTES) return text
  throw new HttpError(422, "draft_too_large")
}

function decodeUpload(value: unknown): Buffer {
  if (typeof value !== "string") throw bad("invalid_body")
  const compact = value.replace(/\s/g, "")
  if (compact.length === 0 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) throw bad("invalid_body")
  const bytes = Buffer.from(compact, "base64")
  if (bytes.length === 0) throw bad("invalid_body")
  if (bytes.length > MAX_SOURCE_BYTES) throw new HttpError(413, "payload_too_large")
  return bytes
}

async function fromBytes(
  bytes: Buffer,
  mimeType: string,
  kind: ReviewSourceKind,
  meta: { documentId: string | null; contractId: string | null; filename: string | null }
): Promise<LoadedSource> {
  const viewer = viewerKind(mimeType)
  if (viewer === "docx") {
    const text = docxPlainText(bytes)
    if (!text) throw new HttpError(422, "source_unreadable")
    return {
      text: cap(text),
      source: { kind, documentId: meta.documentId, contractId: meta.contractId, filename: meta.filename, mimeType, extraction: "docx" },
      classification: null,
    }
  }
  if (viewer === "text" || mimeType === "text/plain") {
    const text = bytes.toString("utf8")
    if (bytes.includes(0)) throw new HttpError(422, "source_unreadable")
    return {
      text: cap(text),
      source: { kind, documentId: meta.documentId, contractId: meta.contractId, filename: meta.filename, mimeType, extraction: "plain_text" },
      classification: null,
    }
  }
  const extracted = await localOcr.extract({ bytes, mimeType })
  if (extracted.text.trim() === "") throw new HttpError(422, "source_unreadable")
  return {
    text: cap(extracted.text),
    source: {
      kind,
      documentId: meta.documentId,
      contractId: meta.contractId,
      filename: meta.filename,
      mimeType,
      extraction: extracted.lowConfidence ? "pdf_runs" : "plain_text",
    },
    classification: null,
  }
}

async function fromVault(
  firmId: string,
  matterId: string,
  clearance: Classification,
  documentId: string
): Promise<LoadedSource> {
  if (!isSafeDocId(documentId)) throw notFound()
  const snap = await adminDb().collection("documents").doc(documentId).get()
  const data = snap.data()
  if (!data || data.firmId !== firmId || isRetiredDocumentRow(data)) throw notFound()
  if (data.matterId !== matterId) throw notFound()
  if (!isKnownClassification(data.classification) || rankOf(data.classification) > rankOf(clearance)) throw notFound()
  const mimeType = typeof data.mimeType === "string" ? data.mimeType : "application/octet-stream"
  const contentHash = typeof data.contentHash === "string" ? data.contentHash : ""
  const ocrId = contentHash ? ocrTextId(firmId, documentId, contentHash) : ""
  if (ocrId) {
    const ocr = (await adminDb().collection("ocr_texts").doc(ocrId).get()).data()
    if (ocr && ocr.firmId === firmId && typeof ocr.text === "string" && ocr.text.trim() !== "") {
      if (isKnownClassification(ocr.classification) && rankOf(ocr.classification) > rankOf(clearance)) throw notFound()
      return withSourceLabel(
        {
          text: cap(ocr.text),
          source: { kind: "vault", documentId, contractId: null, filename: null, mimeType, extraction: "ocr_text" },
          classification: null,
        },
        data.classification,
        ocr.classification
      )
    }
  }
  const storagePath = typeof data.storagePath === "string" ? data.storagePath : ""
  if (storagePath === "" || contentHash === "") throw new HttpError(422, "source_unreadable")
  try {
    const bytes = await getImmutableDocumentObject(hashStore, firmId, storagePath, contentHash)
    return withSourceLabel(await fromBytes(bytes, mimeType, "vault", { documentId, contractId: null, filename: null }), data.classification)
  } catch {
    throw new HttpError(422, "source_unreadable")
  }
}

async function fromContract(firmId: string, matterId: string, clearance: Classification, contractId: string): Promise<LoadedSource> {
  if (!isSafeDocId(contractId)) throw notFound()
  const snap = await adminDb().collection("contracts").doc(contractId).get()
  const data = snap.data()
  if (!data || data.firmId !== firmId || data.matterId !== matterId) throw notFound()
  if (!isKnownClassification(data.classification) || rankOf(data.classification) > rankOf(clearance)) throw notFound()
  if (typeof data.assembledBody !== "string" || data.assembledBody.trim() === "") throw new HttpError(422, "source_unreadable")
  return {
    text: cap(data.assembledBody),
    source: {
      kind: "contract",
      documentId: null,
      contractId,
      filename: null,
      mimeType: "text/plain",
      extraction: "contract_body",
    },
    classification: isKnownClassification(data.classification) ? data.classification : null,
  }
}

export async function loadReviewSource(
  firmId: string,
  matterId: string,
  clearance: Classification,
  data: Record<string, unknown>
): Promise<LoadedSource> {
  const kind = data.sourceKind
  if (kind === "text" || kind === undefined) {
    if (typeof data.text !== "string" || data.text.trim() === "") throw bad("invalid_body")
    return {
      text: cap(data.text),
      source: { kind: "text", documentId: null, contractId: null, filename: null, mimeType: "text/plain", extraction: "plain_text" },
      classification: null,
    }
  }
  if (kind === "upload") {
    const mimeType = typeof data.mimeType === "string" && data.mimeType !== "" ? data.mimeType : "text/plain"
    const filename = typeof data.filename === "string" ? data.filename : null
    assertSafeReviewUpload(mimeType)
    return fromBytes(decodeUpload(data.bytesBase64), mimeType, "upload", { documentId: null, contractId: null, filename })
  }
  if (kind === "vault") {
    if (typeof data.documentId !== "string") throw bad("invalid_query")
    return fromVault(firmId, matterId, clearance, data.documentId)
  }
  if (kind === "contract") {
    if (typeof data.contractId !== "string") throw bad("invalid_query")
    return fromContract(firmId, matterId, clearance, data.contractId)
  }
  throw bad("invalid_source")
}
