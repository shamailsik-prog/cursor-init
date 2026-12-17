import type { Classification } from "@/platform/p1/types"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { checkPermission } from "../../p5/permission"

const OCR_ROLES = new Set(["partner", "associate", "clerk"])

export const badQuery = () => new HttpError(400, "invalid_query")
export const badBody = () => new HttpError(400, "invalid_body")
export const notFound = () => new HttpError(404, "not_found")

export type OcrDocument = {
  id: string
  firmId: string
  matterId: string
  classification: Classification
  contentHash: string
  mimeType: string
}

export function parseId(value: unknown, error: HttpError): string {
  if (!isSafeDocId(value)) throw error
  return value
}

export function requireOcrRole(caller: Caller): void {
  if (!OCR_ROLES.has(caller.role)) throw new HttpError(403, "role_not_permitted")
}

export async function requireOcrMatter(caller: Caller, matterId: string): Promise<Classification> {
  const decision = await checkPermission(caller, "matter.read", matterId)
  if (!decision.allow) {
    if (decision.reason === "audit_unavailable" || decision.reason === "store-unavailable") {
      throw new HttpError(503, "audit_unavailable")
    }
    if (
      decision.reason === "matter-deleted" ||
      decision.reason === "cross-firm" ||
      decision.reason === "clearance" ||
      decision.reason === "not-member"
    ) {
      throw notFound()
    }
    throw new HttpError(403, decision.reason.replaceAll("-", "_"))
  }
  const matter = (await adminDb().collection("matters").doc(matterId).get()).data()
  const label = matter?.classification
  if (!isKnownClassification(label) || matter?.firmId !== caller.firmId) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(label)) throw notFound()
  return label
}

export async function loadOcrDocument(caller: Caller, documentId: string): Promise<OcrDocument> {
  const snap = await adminDb().collection("documents").doc(documentId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || isRetiredDocumentRow(data)) throw notFound()
  if (typeof data.matterId !== "string" || !isSafeDocId(data.matterId)) throw notFound()
  if (!isKnownClassification(data.classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(data.classification)) throw notFound()
  await requireOcrMatter(caller, data.matterId)
  const contentHash = typeof data.contentHash === "string" ? data.contentHash : ""
  if (!/^[0-9a-f]{64}$/.test(contentHash)) throw notFound()
  return {
    id: documentId,
    firmId: caller.firmId,
    matterId: data.matterId,
    classification: data.classification,
    contentHash,
    mimeType: typeof data.mimeType === "string" && data.mimeType.length > 0 ? data.mimeType : "application/octet-stream",
  }
}

/** Caller must clear both the stored OCR label and the document's current label (FA-F04-003). */
export function clearedForOcr(caller: Caller, stored: Classification, document: Classification): boolean {
  return rankOf(caller.clearanceLevel) >= rankOf(stored) && rankOf(caller.clearanceLevel) >= rankOf(document)
}
