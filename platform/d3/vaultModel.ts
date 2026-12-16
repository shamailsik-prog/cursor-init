import { createHash } from "node:crypto"
import { classificationRank, isClassification } from "@/platform/p1/types"
import { inspectDocx } from "@/platform/d3/docxText"

const LABEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u
const MAX_LABELS = 12
const TITLE_MAX = 200

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

/** Written only by the Admin SDK. A client-created version row does not carry it. */
export const VAULT_SERVER_AUTHORITY = "server"

const FIRESTORE_DOC_MAX = 1_048_576
const INLINE_ROW_OVERHEAD = 8_192

/** Base64 expansion plus the rest of the version row, against the Firestore document limit. */
export function inlineVersionFits(rawBytes: number): boolean {
  if (!Number.isInteger(rawBytes) || rawBytes < 1) return false
  const encoded = 4 * Math.ceil(rawBytes / 3)
  return encoded + INLINE_ROW_OVERHEAD <= FIRESTORE_DOC_MAX
}

const STREAM_MIME = new Set([
  "application/pdf",
  "application/json",
  "text/plain",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  DOCX_MIME,
])

export type ViewerKind = "pdf" | "image" | "docx" | "text" | "other"

/**
 * A version, label row, or share is readable only when its own label is known and at or below
 * the caller's clearance. A missing or unknown label is refused, matching the rules' `cleared()`.
 */
export function clearedForLabel(clearance: string, label: unknown): boolean {
  if (!isClassification(clearance) || !isClassification(label)) return false
  return classificationRank(clearance) >= classificationRank(label)
}

/** A version row the server wrote for this document. Client forgeries lack the marker or the matter. */
export function acceptedVaultVersion(
  row: { vaultAuthority?: unknown; matterId?: unknown; classification?: unknown; firmId?: unknown },
  firmId: string,
  matterId: string
): boolean {
  return (
    row.firmId === firmId &&
    row.vaultAuthority === VAULT_SERVER_AUTHORITY &&
    row.matterId === matterId &&
    isClassification(row.classification)
  )
}

export function viewerKind(mimeType: string): ViewerKind {
  if (mimeType === "application/pdf") return "pdf"
  if (mimeType === DOCX_MIME) return "docx"
  if (mimeType === "text/plain" || mimeType === "application/json") return "text"
  if (mimeType.startsWith("image/")) return "image"
  return "other"
}

/** A response Content-Type with no parameters and no header injection. */
export function safeContentType(mimeType: string): string {
  return STREAM_MIME.has(mimeType) ? mimeType : "application/octet-stream"
}

export function nextVersionNumber(latest: number | null): number {
  if (latest === null || !Number.isInteger(latest) || latest < 1) return 2
  return latest + 1
}

export function versionDocId(documentId: string, version: number): string {
  return `${documentId}_${version}`
}

export function shareDocId(documentId: string, granteeId: string): string {
  return `share_${documentId}_${granteeId}`
}

export type LabelParse = { ok: true; labels: string[]; title: string; filename: string } | { ok: false }

/** Labels, title and filename a vault metadata write may store. Empty title and filename stay empty. */
export function parseVaultLabels(input: { labels: unknown; title: unknown; filename: unknown }): LabelParse {
  if (!Array.isArray(input.labels) || input.labels.length > MAX_LABELS) return { ok: false }
  const labels: string[] = []
  for (const label of input.labels) {
    if (typeof label !== "string" || !LABEL_RE.test(label)) return { ok: false }
    if (labels.includes(label)) return { ok: false }
    labels.push(label)
  }
  const title = cleanLine(input.title)
  const filename = cleanLine(input.filename)
  if (title === null || filename === null) return { ok: false }
  if (filename.includes("/") || filename.includes("\\")) return { ok: false }
  return { ok: true, labels, title, filename }
}

function cleanLine(value: unknown): string | null {
  if (value === undefined || value === null) return ""
  if (typeof value !== "string" || value.length > TITLE_MAX) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  return value.trim()
}

export function versionBelongsToDocument(versionId: string, documentId: string): boolean {
  const prefix = `${documentId}_`
  if (!versionId.startsWith(prefix)) return false
  const rest = versionId.slice(prefix.length)
  return /^[1-9]\d{0,8}$/.test(rest)
}

/**
 * Version bytes are stored per matter. The same hash in another matter is a different object,
 * so retiring one matter cannot delete the other's bytes.
 */
export function versionStorageId(matterId: string, contentHash: string): string {
  const matterKey = createHash("sha256").update(matterId).digest("hex").slice(0, 20)
  return `h${matterKey}${contentHash.slice(0, 20)}`
}

/**
 * The type the bytes actually are. A client-claimed type is not used.
 * Null means the bytes matched no signature and are not plain text, so the save is refused.
 */
export function classifyVaultBytes(bytes: Buffer): string | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf"
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png"
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 6) {
    const gif = bytes.subarray(0, 6).toString("ascii")
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif"
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp"
  }
  const docx = inspectDocx(bytes)
  if (docx === "docx") return DOCX_MIME
  if (!isPlainText(bytes)) return null
  const text = bytes.toString("utf8")
  if ((text.startsWith("{") || text.startsWith("[")) && isJsonObject(text)) return "application/json"
  return "text/plain"
}

function isPlainText(bytes: Buffer): boolean {
  if (bytes.length === 0) return false
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i] ?? 0
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue
    if (c < 0x20 || c === 0x7f) return false
  }
  return true
}

function isJsonObject(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed !== null && typeof parsed === "object"
  } catch {
    return false
  }
}
