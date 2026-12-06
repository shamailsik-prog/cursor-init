import { createHash } from "node:crypto"
import { DOCUMENT_CONTENT_HASH_ALG } from "@/platform/d1/documentContentHashAlg"
import { classificationRank, isClassification, type Classification } from "@/platform/p1/types"
import { readDocumentRecord } from "@/platform/d1/documentRecord"
import {
  readMatterDocument,
  type CaseNumberStatus,
  type MatterDocument,
  type MatterStage,
  type MatterStatus,
} from "@/platform/d1/matterDocument"
import type { DocumentRecord } from "@/platform/spine/store"

/**
 * E2E-API-004: the firm-scoped matter export (architecture `generateExport`).
 * The bytes hashed are canonical JSON of the payload with `contentHash` left out,
 * so two equal exports share one digest and a clock never enters the bytes.
 */

export const MATTER_EXPORT_SCHEMA = "sikander.matter-export.v1"

/** Staff who may export. An intern may read a matter and still may not export it. */
export const MATTER_EXPORT_ROLES = ["partner", "associate", "clerk"] as const

export type MatterExportKind = "record" | "package"

export type MatterExportMatter = {
  matterId: string
  firmId: string
  clientId: string
  title: string
  classification: Classification
  matterNo: string | null
  stage: MatterStage
  status: MatterStatus
  courtId: string | null
  caseNumber: string | null
  caseNumberStatus: CaseNumberStatus
  conflictCheckId: string | null
  createdBy: string | null
}

export type MatterExportDocument = {
  documentId: string
  classification: Classification
  /** sha256 of the firm id followed by the file bytes. See DOCUMENT_CONTENT_HASH_ALG. */
  contentHash: string
  sourceChannel: DocumentRecord["sourceChannel"]
  mimeType: string
  byteSize: number
  objectVersion: number
  isImmutable: boolean
  objectBytesStatus: "available" | "missing"
  uploadedBy: string
}

export type MatterExportPackage = {
  packageId: string
  matterId: string
  draftId: string
  classification: Classification
  status: "pending_partner_approval" | "approved" | "rejected"
  citationStatus: "OK" | "OVERRULED" | "UNVERIFIED"
  temporalAllOk: boolean
  draftBodySha256: string | null
  citedRefs: string[]
}

export type MatterExportBody = {
  schema: typeof MATTER_EXPORT_SCHEMA
  /** sha256 of the canonical JSON with `contentHash` omitted. Not the document byte hash. */
  hashAlg: "sha256"
  documentContentHashAlg: typeof DOCUMENT_CONTENT_HASH_ALG
  kind: MatterExportKind
  matter: MatterExportMatter
  documents: MatterExportDocument[]
  filingPackage: MatterExportPackage | null
  contentHash: string
}

export type ExportRefusal = { ok: false; status: 400 | 403 | 404 | 409; code: string }

const PACKAGE_STATUSES = ["pending_partner_approval", "approved", "rejected"] as const
const CITATION_STATUSES = ["OK", "OVERRULED", "UNVERIFIED"] as const

const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value)

/** A single Firestore document id: non-empty, at most 128 chars, no slash, not reserved. */
export function isExportDocId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.length <= 128 &&
    !value.includes("/") &&
    value !== "." &&
    value !== ".." &&
    !/^__.*__$/.test(value)
  )
}

export function matterExportRoleAllowed(role: string): boolean {
  return (MATTER_EXPORT_ROLES as readonly string[]).includes(role)
}

export function parseMatterExportRequest(
  data: Record<string, unknown>
): { ok: true; matterId: string; kind: MatterExportKind; packageId: string | null } | ExportRefusal {
  if (!isExportDocId(data.matterId)) return { ok: false, status: 400, code: "invalid_query" }
  if (data.kind !== "record" && data.kind !== "package") return { ok: false, status: 400, code: "invalid_query" }
  if (data.kind === "record") return { ok: true, matterId: data.matterId, kind: "record", packageId: null }
  if (!isExportDocId(data.packageId)) return { ok: false, status: 400, code: "invalid_query" }
  return { ok: true, matterId: data.matterId, kind: "package", packageId: data.packageId }
}

/** A row the vault has retired. Checked before the record parser, so a broken retired row is omitted. */
export function isRetiredDocumentRow(data: unknown): boolean {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false
  const row = data as Record<string, unknown>
  if (row.deleted === true || row.tombstoned === true) return true
  if (row.status === "deleted" || row.status === "tombstoned") return true
  return row.deletedAt != null
}

/** JSON with object keys sorted at every level (array order kept). `undefined` fields are dropped. */
export function exportCanonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(exportCanonicalJson).join(",")}]`
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>
    const entries = Object.keys(obj)
      .filter((key) => obj[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${exportCanonicalJson(obj[key])}`)
    return `{${entries.join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

export function projectExportMatter(matterId: string, matter: MatterDocument): MatterExportMatter {
  return {
    matterId,
    firmId: matter.firmId,
    clientId: matter.clientId,
    title: matter.title,
    classification: matter.classification,
    matterNo: matter.matterNo,
    stage: matter.stage,
    status: matter.status,
    courtId: matter.courtId,
    caseNumber: matter.caseNumber,
    caseNumberStatus: matter.caseNumberStatus,
    conflictCheckId: matter.conflictCheckId,
    createdBy: matter.createdBy,
  }
}

function projectDocument(record: DocumentRecord): MatterExportDocument {
  return {
    documentId: record.id,
    classification: record.classification,
    contentHash: record.contentHash,
    sourceChannel: record.sourceChannel,
    mimeType: record.mimeType,
    byteSize: record.byteSize,
    objectVersion: record.objectVersion,
    isImmutable: record.isImmutable,
    objectBytesStatus: record.objectBytesStatus,
    uploadedBy: record.uploadedBy,
  }
}

/**
 * Live rows at or under the caller's clearance, sorted by document id.
 * A live row that fails the document parser, or that names another firm or matter, refuses the export.
 * A row above the caller's clearance is omitted with no count and no id.
 */
export function selectExportDocuments(
  rows: readonly { id: string; data: unknown }[],
  scope: { firmId: string; matterId: string; clearance: Classification }
): { ok: true; documents: MatterExportDocument[] } | ExportRefusal {
  const ceiling = classificationRank(scope.clearance)
  const documents: MatterExportDocument[] = []
  for (const row of rows) {
    if (isRetiredDocumentRow(row.data)) continue
    const record = readDocumentRecord(row.id, row.data)
    if (!record || record.firmId !== scope.firmId || record.matterId !== scope.matterId) {
      return { ok: false, status: 409, code: "document_malformed" }
    }
    if (classificationRank(record.classification) > ceiling) continue
    documents.push(projectDocument(record))
  }
  documents.sort((a, b) => a.documentId.localeCompare(b.documentId))
  return { ok: true, documents }
}

/**
 * A filing package the caller named. Another firm's row, or a row for another matter, is
 * `not_found` before any field check. A package above the caller's clearance is `clearance`.
 */
export function readExportPackage(
  packageId: string,
  data: unknown,
  scope: { firmId: string; matterId: string; clearance: Classification }
): { ok: true; filingPackage: MatterExportPackage } | ExportRefusal {
  if (data == null) return { ok: false, status: 404, code: "not_found" }
  if (typeof data !== "object" || Array.isArray(data)) return { ok: false, status: 409, code: "package_malformed" }
  const row = data as Record<string, unknown>
  if (typeof row.firmId === "string" && row.firmId !== scope.firmId) return { ok: false, status: 404, code: "not_found" }
  if (typeof row.matterId === "string" && row.matterId !== scope.matterId) return { ok: false, status: 404, code: "not_found" }
  if (row.firmId !== scope.firmId || row.matterId !== scope.matterId) return { ok: false, status: 409, code: "package_malformed" }
  if (!isClassification(row.classification)) return { ok: false, status: 409, code: "package_malformed" }
  if (classificationRank(row.classification) > classificationRank(scope.clearance)) {
    return { ok: false, status: 403, code: "clearance" }
  }
  if (typeof row.draftId !== "string" || row.draftId.trim() === "") return { ok: false, status: 409, code: "package_malformed" }
  if (!oneOf(PACKAGE_STATUSES, row.status)) return { ok: false, status: 409, code: "package_malformed" }
  if (!oneOf(CITATION_STATUSES, row.citationStatus)) return { ok: false, status: 409, code: "package_malformed" }
  if (typeof row.temporalAllOk !== "boolean") return { ok: false, status: 409, code: "package_malformed" }
  let draftBodySha256: string | null
  if (row.draftBodySha256 === undefined || row.draftBodySha256 === null) draftBodySha256 = null
  else if (typeof row.draftBodySha256 === "string") draftBodySha256 = row.draftBodySha256
  else return { ok: false, status: 409, code: "package_malformed" }
  let citedRefs: string[]
  if (row.citedRefs === undefined || row.citedRefs === null) citedRefs = []
  else if (Array.isArray(row.citedRefs) && row.citedRefs.every((ref) => typeof ref === "string")) {
    citedRefs = [...row.citedRefs].sort((a, b) => a.localeCompare(b))
  } else return { ok: false, status: 409, code: "package_malformed" }
  return {
    ok: true,
    filingPackage: {
      packageId,
      matterId: scope.matterId,
      draftId: row.draftId,
      classification: row.classification,
      status: row.status,
      citationStatus: row.citationStatus,
      temporalAllOk: row.temporalAllOk,
      draftBodySha256,
      citedRefs,
    },
  }
}

/** The highest classification among the matter, the included documents and the package. Rank, not label order. */
export function highestIncludedClassification(labels: readonly Classification[]): Classification {
  const first = labels[0]
  if (first === undefined) throw new Error("export classification needs a label")
  return labels.reduce((best, label) => (classificationRank(label) > classificationRank(best) ? label : best), first)
}

/**
 * What a rebuild idempotency record keeps of an export answer: the fingerprint's sibling fields
 * (status is stored beside this), never the matter, the documents or the package.
 */
export function matterExportReplayDigest(body: Record<string, unknown>): Record<string, unknown> {
  const error = body.error
  if (typeof error === "object" && error !== null && !Array.isArray(error)) {
    const code = (error as { code?: unknown }).code
    if (typeof code === "string") return { error: { code } }
  }
  const digest: Record<string, unknown> = {
    documentCount: Array.isArray(body.documents) ? body.documents.length : 0,
    matterCount: body.matter !== null && typeof body.matter === "object" ? 1 : 0,
  }
  if (typeof body.schema === "string") digest.schema = body.schema
  if (body.kind === "record" || body.kind === "package") digest.kind = body.kind
  if (typeof body.contentHash === "string") digest.contentHash = body.contentHash
  return digest
}

/** The export body. `contentHash` is sha256 of the canonical payload with that field omitted. */
export function renderMatterExport(input: {
  kind: MatterExportKind
  matter: MatterExportMatter
  documents: readonly MatterExportDocument[]
  filingPackage: MatterExportPackage | null
}): MatterExportBody {
  const payload: Omit<MatterExportBody, "contentHash"> = {
    schema: MATTER_EXPORT_SCHEMA,
    hashAlg: "sha256",
    documentContentHashAlg: DOCUMENT_CONTENT_HASH_ALG,
    kind: input.kind,
    matter: input.matter,
    documents: [...input.documents].sort((a, b) => a.documentId.localeCompare(b.documentId)),
    filingPackage: input.filingPackage,
  }
  const contentHash = createHash("sha256").update(exportCanonicalJson(payload), "utf8").digest("hex")
  return { ...payload, contentHash }
}

/** Re-read a stored matter through the shared validator. Null when the row is not an object. */
export function exportMatterFromStored(matterId: string, data: unknown): MatterExportMatter | null {
  const matter = readMatterDocument(data)
  return matter ? projectExportMatter(matterId, matter) : null
}
