/**
 * A 2xx response is a success only when the body is a JSON object that carries
 * the identifier that step writes. A proxy page, an empty object, or a missing
 * lock is a failure.
 */

export type OutcomeKind = "recorded" | "blocked" | "missing" | "failure"

export type StepJudgement = {
  kind: OutcomeKind
  code: string
  summary: string
}

function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body)
}

function safeCode(value: unknown): string {
  if (typeof value !== "string") return "unspecified"
  const trimmed = value.trim()
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(trimmed)) return "unspecified"
  return trimmed
}

export function readErrorCode(body: unknown): string {
  if (!isRecord(body)) return "unspecified"
  const error = body.error
  if (isRecord(error) && typeof error.code === "string") return safeCode(error.code)
  if (typeof error === "string") return safeCode(error)
  if (typeof body.code === "string") return safeCode(body.code)
  return "unspecified"
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}

export function judgeStep(input: {
  status: number
  body: unknown
  identifier: string | null
  blocked?: boolean
  missing?: boolean
}): StepJudgement {
  const { status, body } = input
  if (status < 200 || status >= 300) {
    const fromBody = isRecord(body) ? readErrorCode(body) : "unreadable_body"
    const code = fromBody === "unspecified" && status === 0 ? "request_failed" : fromBody
    return { kind: "failure", code, summary: `Failed · HTTP ${status} · ${code}` }
  }
  if (!isRecord(body)) {
    return {
      kind: "failure",
      code: "unreadable_body",
      summary: `Failed · HTTP ${status} · unreadable_body · The response was not JSON.`,
    }
  }
  const identifier = input.identifier?.trim() ?? ""
  if (identifier === "") {
    const fromBody = readErrorCode(body)
    const code = fromBody === "unspecified" ? "missing_identifier" : fromBody
    const detail =
      code === "missing_identifier"
        ? "The response did not include the expected identifier."
        : "The response did not record the step."
    return { kind: "failure", code, summary: `Failed · HTTP ${status} · ${code} · ${detail}` }
  }
  if (input.blocked) {
    return { kind: "blocked", code: "", summary: `Blocked · HTTP ${status}` }
  }
  const corpusMissing = input.missing === true || body.status === "missing"
  if (corpusMissing) {
    const reason = typeof body.reason === "string" ? safeCode(body.reason) : "missing"
    return { kind: "missing", code: reason, summary: `Missing · HTTP ${status} · ${reason}` }
  }
  return { kind: "recorded", code: "", summary: `Recorded · HTTP ${status}` }
}

export function clientIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.clientId) : null
}

export function matterIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.matterId) : null
}

export function documentIdOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.doc)) return null
  return nonEmpty(body.result.doc.id)
}

export function draftIdOf(body: unknown): string | null {
  if (!isRecord(body)) return null
  const top = nonEmpty(body.draftId)
  if (top) return top
  return isRecord(body.draft) ? nonEmpty(body.draft.draftId) : null
}

/** The approval id only when the draft is approved and locked. */
export function approvalLockOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.draft)) return null
  if (body.draft.status !== "approved" || body.draft.locked !== true) return null
  return nonEmpty(body.draft.draftId) ?? "approved"
}

export function packageIdOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.filingPackage)) return null
  return nonEmpty(body.result.filingPackage.id)
}

export function exportManifestMarker(body: unknown): string | null {
  if (!isRecord(body)) return null
  if (body.schema !== "sikander.matter-export.v1") return null
  if (typeof body.contentHash !== "string" || !/^[0-9a-f]{64}$/i.test(body.contentHash)) return null
  if (!isRecord(body.matter) || nonEmpty(body.matter.matterId) === null) return null
  return body.contentHash
}

export function conflictCheckIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.checkId) : null
}

export function conflictBlocked(body: unknown): boolean {
  return isRecord(body) && body.result !== "CLEAR"
}

export function gateResultIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.resultId) : null
}

export function gateBlocked(body: unknown): boolean {
  return isRecord(body) && body.status !== "OK"
}

export function preflightMarker(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.result)) return null
  const inner = body.result.result
  if (typeof inner.ok !== "boolean" && typeof inner.citationStatus !== "string") return null
  return nonEmpty(inner.citationStatus) ?? "preflight"
}

export function preflightBlocked(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.result)) return false
  return body.result.result.ok === false
}

/** Present when bytes came back. The marker is never the base64 itself. */
export function documentBytesMarker(body: unknown): string | null {
  if (!isRecord(body)) return null
  if (typeof body.contentBase64 !== "string" || body.contentBase64 === "") return null
  if (typeof body.byteSize !== "number") return null
  return "bytes"
}

export function savedDraftIdOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.draft)) return null
  return nonEmpty(body.draft.draftId)
}

export function mimeTypeOf(body: unknown): string {
  if (!isRecord(body) || !isRecord(body.doc) || typeof body.doc.mimeType !== "string") return ""
  return body.doc.mimeType.split(";")[0]?.trim() ?? ""
}

const MIME_EXTENSION: Record<string, string> = {
  "text/plain": ".txt",
  "text/html": ".html",
  "text/csv": ".csv",
  "application/pdf": ".pdf",
  "application/json": ".json",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
}

export function extensionForMime(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? ""
  if (base === "" || base === "application/octet-stream") return ""
  const known = MIME_EXTENSION[base]
  if (known) return known
  const subtype = base.split("/")[1] ?? ""
  if (!/^[a-z0-9][a-z0-9.+-]{0,31}$/.test(subtype)) return ""
  const leaf = subtype.split(".").pop() ?? subtype
  if (leaf === "bin" || leaf === "octet-stream") return ""
  return `.${leaf}`
}

export function downloadName(documentId: string, mimeType: string): string {
  const safe = documentId.replace(/[^A-Za-z0-9_-]/g, "") || "document"
  return `${safe}${extensionForMime(mimeType)}`
}
