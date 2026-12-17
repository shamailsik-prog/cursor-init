import { describe, expect, it } from "vitest"
import { reprocessLegacyJobId } from "../src/d3/ocr/reprocess"
import {
  OCR_UNAVAILABLE_REVIEW,
  ocrUnavailableReason,
  publishedLawyerOcrText,
  summarizeLawyerOcr,
} from "../src/d3/ocr/status"

describe("Module 8 lawyer OCR status", () => {
  it("treats a missing ocrStatus as queued", () => {
    expect(summarizeLawyerOcr([])).toEqual({ ocrJobs: 0, ocrStatus: "none", reason: null })
    expect(summarizeLawyerOcr([{ jobType: "index" }])).toEqual({ ocrJobs: 0, ocrStatus: "none", reason: null })
    expect(summarizeLawyerOcr([{ jobType: "ocr" }])).toEqual({ ocrJobs: 1, ocrStatus: "queued", reason: null })
    expect(summarizeLawyerOcr([{ jobType: "ocr", engine: "p2", ocrStatus: "queued" }])).toEqual({
      ocrJobs: 0,
      ocrStatus: "none",
      reason: null,
    })
  })

  it("shows in-flight reprocess ahead of a finished sibling", () => {
    expect(
      summarizeLawyerOcr([
        { jobType: "ocr", ocrStatus: "done" },
        { jobType: "ocr", ocrStatus: "queued" },
      ])
    ).toEqual({ ocrJobs: 2, ocrStatus: "queued", reason: null })
    expect(
      summarizeLawyerOcr([
        { jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "ocr_failed" },
        { jobType: "ocr", ocrStatus: "running" },
      ])
    ).toEqual({ ocrJobs: 2, ocrStatus: "running", reason: null })
  })

  it("surfaces provider_unsupported and kill-switch codes as blocked, not generic failed", () => {
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "provider_unsupported" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "blocked", reason: "provider_unsupported" })
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "kill_switch_firm" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "blocked", reason: "kill_switch_firm" })
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "ocr_blocked" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "blocked", reason: "ocr_blocked" })
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "object_unavailable" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "failed", reason: "object_unavailable" })
  })

  it("does not treat a swapped failed/blocked comparison as blocked", () => {
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "ocr_timeout" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "failed", reason: "ocr_timeout" })
    expect(
      summarizeLawyerOcr([{ jobType: "ocr", ocrStatus: "done", ocrFailureCode: "provider_unsupported" }])
    ).toEqual({ ocrJobs: 1, ocrStatus: "done", reason: null })
  })

  it("a later done job supersedes a historical blocked or failed sibling", () => {
    expect(
      summarizeLawyerOcr([
        { jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "provider_unsupported" },
        { jobType: "ocr", ocrStatus: "done" },
      ])
    ).toEqual({ ocrJobs: 2, ocrStatus: "done", reason: null })
    expect(
      summarizeLawyerOcr([
        { jobType: "ocr", ocrStatus: "failed", ocrFailureCode: "ocr_failed" },
        { jobType: "ocr", ocrStatus: "done" },
      ])
    ).toEqual({ ocrJobs: 2, ocrStatus: "done", reason: null })
  })

  it("marks image-only and blocked scans as unavailable for review, never inventing text", () => {
    expect(
      ocrUnavailableReason({
        mimeType: "image/png",
        lowConfidence: true,
        text: "",
        status: "done",
        reason: null,
      })
    ).toBe(OCR_UNAVAILABLE_REVIEW)
    expect(
      ocrUnavailableReason({
        mimeType: "application/pdf",
        lowConfidence: true,
        text: "%PDF",
        status: "done",
        reason: null,
      })
    ).toBe(OCR_UNAVAILABLE_REVIEW)
    expect(
      ocrUnavailableReason({
        mimeType: "text/plain",
        lowConfidence: false,
        text: "Synthetic plaint 2099.",
        status: "done",
        reason: null,
      })
    ).toBe(null)
    expect(
      ocrUnavailableReason({
        mimeType: "text/plain",
        lowConfidence: true,
        text: "Synthetic plaint 2099.",
        status: "done",
        reason: null,
      })
    ).toBe(null)
    expect(
      ocrUnavailableReason({
        mimeType: "image/tiff",
        lowConfidence: false,
        text: "",
        status: "blocked",
        reason: "provider_unsupported",
      })
    ).toBe(OCR_UNAVAILABLE_REVIEW)
  })

  it("drops stub byte fragments when the unavailable reason is set", () => {
    expect(publishedLawyerOcrText(OCR_UNAVAILABLE_REVIEW, "IHDR\nIDAT")).toBe(null)
    expect(publishedLawyerOcrText(OCR_UNAVAILABLE_REVIEW, "%PDF-1.4")).toBe(null)
    expect(publishedLawyerOcrText(null, "Synthetic plaint 2099.")).toBe("Synthetic plaint 2099.")
  })
})

describe("Module 8 reprocess job identity", () => {
  it("is stable for the same key and changes when the key changes", () => {
    const hash = "ab".repeat(32)
    const a = reprocessLegacyJobId("firm-1", "doc-1", hash, "Key-One")
    const b = reprocessLegacyJobId("firm-1", "doc-1", hash, "key-one")
    const c = reprocessLegacyJobId("firm-1", "doc-1", hash, "key-two")
    expect(a).toBe(b)
    expect(a.startsWith("ocrR")).toBe(true)
    expect(a).toHaveLength(44)
    expect(c).not.toBe(a)
  })
})
