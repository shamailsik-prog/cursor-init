import { FieldPath, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { ocrTextId } from "../../p1/ocrCall"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Data, FirmOperation } from "../../p5/common"
import {
  badBody,
  badQuery,
  clearedForOcr,
  loadOcrDocument,
  notFound,
  parseId,
  requireOcrMatter,
  requireOcrRole,
} from "./access"
import { createReprocessLegacyJob } from "./reprocess"
import { ocrUnavailableReason, publishedLawyerOcrText, summarizeLawyerOcr, type LawyerOcrJobLike } from "./status"

const LIST_CAP = 100

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    const n = (value as { toMillis: () => number }).toMillis()
    return typeof n === "number" ? n : null
  }
  return null
}

async function listLegacyOcrJobs(firmId: string, documentId: string): Promise<LawyerOcrJobLike[]> {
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

function readOcrText(data: DocumentData | undefined, firmId: string, documentId: string): {
  text: string
  confidence: number | null
  lowConfidence: boolean
  truncated: boolean
  classification: Classification
  provider: string | null
  mimeType: string
  contentHash: string
  reviewed: boolean
  reviewedAt: number | null
  reviewedBy: string | null
  matterId: string | null
} | null {
  if (!data || data.firmId !== firmId || data.documentId !== documentId) return null
  if (!isKnownClassification(data.classification)) return null
  return {
    text: typeof data.text === "string" ? data.text : "",
    confidence: typeof data.confidence === "number" ? data.confidence : null,
    lowConfidence: data.lowConfidence === true,
    truncated: data.truncated === true,
    classification: data.classification,
    provider: typeof data.provider === "string" ? data.provider : null,
    mimeType: typeof data.mimeType === "string" ? data.mimeType : "",
    contentHash: typeof data.contentHash === "string" ? data.contentHash : "",
    reviewed: data.reviewed === true,
    reviewedAt: millis(data.reviewedAt),
    reviewedBy: typeof data.reviewedBy === "string" ? data.reviewedBy : null,
    matterId: typeof data.matterId === "string" ? data.matterId : null,
  }
}

async function publicOcr(callerFirm: string, documentId: string, contentHash: string, mimeType: string, documentLabel: Classification, callerClearance: Classification) {
  const resultId = ocrTextId(callerFirm, documentId, contentHash)
  const snap = await adminDb().collection("ocr_texts").doc(resultId).get()
  const row = readOcrText(snap.data(), callerFirm, documentId)
  const jobs = await listLegacyOcrJobs(callerFirm, documentId)
  const summary = summarizeLawyerOcr(jobs)
  if (!row) {
    return {
      documentId,
      ocrTextId: resultId,
      contentHash,
      text: null as string | null,
      confidence: null as number | null,
      lowConfidence: null as boolean | null,
      truncated: false,
      classification: documentLabel,
      provider: null as string | null,
      mimeType,
      reviewed: false,
      reviewedAt: null as number | null,
      reviewedBy: null as string | null,
      ocrStatus: summary.ocrStatus,
      reason: summary.reason,
      unavailableReason: summary.ocrStatus === "blocked" ? ocrUnavailableReason({
        mimeType,
        lowConfidence: true,
        text: "",
        status: summary.ocrStatus,
        reason: summary.reason,
      }) : null,
    }
  }
  if (rankOf(callerClearance) < rankOf(row.classification) || rankOf(callerClearance) < rankOf(documentLabel)) {
    throw notFound()
  }
  const unavailableReason = ocrUnavailableReason({
    mimeType: row.mimeType || mimeType,
    lowConfidence: row.lowConfidence,
    text: row.text,
    status: summary.ocrStatus,
    reason: summary.reason,
  })
  return {
    documentId,
    ocrTextId: resultId,
    contentHash: row.contentHash || contentHash,
    text: publishedLawyerOcrText(unavailableReason, row.text),
    confidence: row.confidence,
    lowConfidence: row.lowConfidence,
    truncated: row.truncated,
    classification: row.classification,
    provider: row.provider,
    mimeType: row.mimeType || mimeType,
    reviewed: row.reviewed,
    reviewedAt: row.reviewedAt,
    reviewedBy: row.reviewedBy,
    ocrStatus: summary.ocrStatus,
    reason: summary.reason,
    unavailableReason,
  }
}

export const getOcrTextOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "ocr.get",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badQuery())
    audit.target = `ocr_texts/${documentId}`
    requireOcrRole(caller)
    const doc = await loadOcrDocument(caller, documentId)
    audit.classification = doc.classification
    audit.target = `ocr_texts/${ocrTextId(caller.firmId, documentId, doc.contentHash)}`
    const body = await publicOcr(caller.firmId, documentId, doc.contentHash, doc.mimeType, doc.classification, caller.clearanceLevel)
    if (body.text !== null && !clearedForOcr(caller, body.classification, doc.classification)) throw notFound()
    await audit.allow()
    return body
  },
}

export const getOcrStatusOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "ocr.status",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badQuery())
    audit.target = `documents/${documentId}`
    requireOcrRole(caller)
    const doc = await loadOcrDocument(caller, documentId)
    audit.classification = doc.classification
    const body = await publicOcr(caller.firmId, documentId, doc.contentHash, doc.mimeType, doc.classification, caller.clearanceLevel)
    await audit.allow()
    return {
      documentId,
      ocrStatus: body.ocrStatus,
      reason: body.reason,
      unavailableReason: body.unavailableReason,
      lowConfidence: body.lowConfidence,
      reviewed: body.reviewed,
      classification: body.classification,
    }
  },
}

export const listLowConfidenceOcrOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "ocr.list",
  target: "matters",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badQuery())
    audit.target = `matters/${matterId}`
    requireOcrRole(caller)
    await requireOcrMatter(caller, matterId)
    const snap = await adminDb()
      .collection("documents")
      .where("firmId", "==", caller.firmId)
      .where("matterId", "==", matterId)
      .orderBy(FieldPath.documentId())
      .limit(LIST_CAP + 1)
      .get()
    const items = []
    for (const row of snap.docs.slice(0, LIST_CAP)) {
      const docId = row.id
      const docData = row.data()
      if (docData.firmId !== caller.firmId) continue
      if (!isKnownClassification(docData.classification)) continue
      if (rankOf(caller.clearanceLevel) < rankOf(docData.classification)) continue
      const contentHash = typeof docData.contentHash === "string" ? docData.contentHash : ""
      if (!/^[0-9a-f]{64}$/.test(contentHash)) continue
      const mimeType = typeof docData.mimeType === "string" ? docData.mimeType : ""
      let view: Awaited<ReturnType<typeof publicOcr>>
      try {
        view = await publicOcr(caller.firmId, docId, contentHash, mimeType, docData.classification, caller.clearanceLevel)
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) continue
        throw err
      }
      if (view.ocrStatus === "blocked") continue
      if (view.lowConfidence === null) continue
      const flagged = view.lowConfidence === true || view.unavailableReason !== null
      if (!flagged) continue
      if (view.reviewed) continue
      items.push({
        documentId: docId,
        ocrTextId: view.ocrTextId,
        classification: view.classification,
        ocrStatus: view.ocrStatus,
        reason: view.reason,
        confidence: view.confidence,
        lowConfidence: view.lowConfidence,
        unavailableReason: view.unavailableReason,
        reviewed: view.reviewed,
      })
    }
    await audit.allow()
    return { matterId, items, truncated: snap.size > LIST_CAP }
  },
}

export const reprocessOcrOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "ocr.reprocess",
  target: "documents",
  run: async (session, data: Data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    audit.target = `documents/${documentId}`
    requireOcrRole(caller)
    const doc = await loadOcrDocument(caller, documentId)
    const matterLabel = await requireOcrMatter(caller, doc.matterId)
    audit.classification = rankOf(doc.classification) >= rankOf(matterLabel) ? doc.classification : matterLabel
    const at = Timestamp.fromMillis(session.now ?? Date.now())
    const queued = await adminDb().runTransaction(async (tx) => {
      const result = await createReprocessLegacyJob(tx, session, doc, matterLabel, at)
      await audit.stage(tx, "allow", "ok")
      return result
    })
    audit.committed()
    return {
      documentId,
      jobId: queued.jobId,
      ocrStatus: "queued",
      fidelity: "high",
    }
  },
}

export const reviewOcrOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "ocr.review",
  target: "documents",
  run: async (session, data: Data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    requireOcrRole(caller)
    const doc = await loadOcrDocument(caller, documentId)
    const resultId = ocrTextId(caller.firmId, documentId, doc.contentHash)
    audit.target = `ocr_texts/${resultId}`
    const at = Timestamp.fromMillis(session.now ?? Date.now())
    const reviewed = await adminDb().runTransaction(async (tx) => {
      const ref = adminDb().collection("ocr_texts").doc(resultId)
      const snap = await tx.get(ref)
      const row = readOcrText(snap.data(), caller.firmId, documentId)
      if (!row) throw notFound()
      if (!clearedForOcr(caller, row.classification, doc.classification)) throw notFound()
      if (row.matterId !== doc.matterId) throw notFound()
      const published = rankOf(doc.classification) > rankOf(row.classification) ? doc.classification : row.classification
      audit.classification = published
      const patch: Record<string, unknown> = {
        reviewed: true,
        reviewedAt: at,
        reviewedBy: caller.uid,
        updatedAt: at,
      }
      if (published !== row.classification) patch.classification = published
      tx.update(ref, patch)
      await audit.stage(tx, "allow", "ok")
      return { classification: published, reviewed: true }
    })
    audit.committed()
    return {
      documentId,
      ocrTextId: resultId,
      reviewed: reviewed.reviewed,
      classification: reviewed.classification,
    }
  },
}
