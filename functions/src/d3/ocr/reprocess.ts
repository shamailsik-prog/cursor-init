import { createHash } from "node:crypto"
import { Timestamp, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { aggregateClassification } from "../../p1/ocrAggregate"
import type { Session } from "../../p5/common"
import { HttpError } from "../../http/errors"
import type { OcrDocument } from "./access"

export function reprocessLegacyJobId(firmId: string, documentId: string, contentHash: string, idempotencyKey: string): string {
  return (
    "ocrR" +
    createHash("sha256")
      .update(`${firmId}\0${documentId}\0${contentHash}\0${idempotencyKey.toLowerCase()}`)
      .digest("hex")
      .slice(0, 40)
  )
}

export async function createReprocessLegacyJob(
  tx: Transaction,
  session: Session,
  doc: OcrDocument,
  matterLabel: Classification,
  at: Timestamp
): Promise<{ jobId: string; created: boolean }> {
  const key = session.idempotencyKey
  if (typeof key !== "string" || key.length < 1 || key.length > 512) throw new HttpError(400, "invalid_idempotency_key")
  const jobId = reprocessLegacyJobId(session.caller.firmId, doc.id, doc.contentHash, key)
  const ref = adminDb().collection("jobs").doc(jobId)
  const existing = await tx.get(ref)
  if (existing.exists) {
    if (existing.get("firmId") !== session.caller.firmId || existing.get("documentId") !== doc.id) {
      throw new HttpError(409, "conflict")
    }
    return { jobId, created: false }
  }
  const classification = aggregateClassification([doc.classification, matterLabel])
  tx.create(ref, {
    jobType: "ocr",
    firmId: session.caller.firmId,
    documentId: doc.id,
    matterId: doc.matterId,
    classification,
    idempotencyKey: key,
    ocrStatus: "queued",
    ocrFidelity: "high",
    createdBy: session.caller.uid,
    createdAt: at,
  })
  return { jobId, created: true }
}
