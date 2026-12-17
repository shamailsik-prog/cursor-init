/**
 * Lawyer-facing OCR progress for one document (Module 8).
 * Built from legacy `jobType: "ocr"` rows and the stored `ocr_texts` row.
 * Does not invent extracted text.
 */

export const OCR_UNAVAILABLE_REVIEW = "OCR unavailable - needs review"

export type LawyerOcrStatus = "none" | "queued" | "running" | "done" | "failed" | "blocked"

const BLOCK_CODES = new Set(["provider_unsupported", "ocr_blocked", "kill_switch_platform", "kill_switch_firm"])

export type LawyerOcrJobLike = {
  jobType: string
  engine?: unknown
  ocrStatus?: string | null
  ocrFailureCode?: string | null
}

export type LawyerOcrSummary = {
  ocrJobs: number
  ocrStatus: LawyerOcrStatus
  reason: string | null
}

function isLegacyOcr(job: LawyerOcrJobLike): boolean {
  return job.jobType === "ocr" && job.engine == null
}

function isBlockCode(code: string | null | undefined): boolean {
  return typeof code === "string" && BLOCK_CODES.has(code)
}

/**
 * One status for the document's OCR jobs, including P1 blocks.
 * A missing `ocrStatus` is queued. A block code is shown as blocked, ahead of a
 * generic failure. In-flight work (queued/running) is shown ahead of a finished
 * sibling so a reprocess is visible.
 */
export function summarizeLawyerOcr(jobs: readonly LawyerOcrJobLike[]): LawyerOcrSummary {
  const ocr = jobs.filter(isLegacyOcr)
  if (ocr.length === 0) return { ocrJobs: 0, ocrStatus: "none", reason: null }
  const statuses = ocr.map((job) => job.ocrStatus)
  if (statuses.some((status) => status === "running")) {
    return { ocrJobs: ocr.length, ocrStatus: "running", reason: null }
  }
  if (statuses.some((status) => status !== "done" && status !== "failed" && status !== "running")) {
    return { ocrJobs: ocr.length, ocrStatus: "queued", reason: null }
  }
  if (statuses.some((status) => status === "done")) {
    return { ocrJobs: ocr.length, ocrStatus: "done", reason: null }
  }
  const blocked = ocr.find((job) => job.ocrStatus === "failed" && isBlockCode(job.ocrFailureCode))
  if (blocked) {
    const reason = typeof blocked.ocrFailureCode === "string" ? blocked.ocrFailureCode : "ocr_blocked"
    return { ocrJobs: ocr.length, ocrStatus: "blocked", reason }
  }
  if (statuses.some((status) => status === "failed")) {
    const failed = ocr.find((job) => job.ocrStatus === "failed")
    const reason = typeof failed?.ocrFailureCode === "string" ? failed.ocrFailureCode : "ocr_failed"
    return { ocrJobs: ocr.length, ocrStatus: "failed", reason }
  }
  return { ocrJobs: ocr.length, ocrStatus: "done", reason: null }
}

export function ocrUnavailableReason(opts: {
  mimeType: string
  lowConfidence: boolean
  text: string
  status: LawyerOcrStatus
  reason: string | null
}): string | null {
  if (opts.status === "blocked") return OCR_UNAVAILABLE_REVIEW
  if (!opts.lowConfidence) return null
  const mime = opts.mimeType.toLowerCase()
  const textLike = mime.startsWith("text/") || mime === "application/json"
  if (textLike && opts.text.length > 0) return null
  return OCR_UNAVAILABLE_REVIEW
}

/** Lawyer-facing OCR text. Stub byte fragments stay off the wire when the scan is unavailable. */
export function publishedLawyerOcrText(unavailableReason: string | null, storedText: string): string | null {
  return unavailableReason ? null : storedText
}
