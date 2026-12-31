import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { HttpError } from "../functions/src/http/errors"
import { parseExportFormat } from "../functions/src/d7/crossExam/ops"
import { parseSourceRef } from "../functions/src/d7/crossExam/sources"

describe("L11.3 parse guards", () => {
  it("unknown export format returns 400 and does not default to pdf", () => {
    expect(() => parseExportFormat("rtf")).toThrow(HttpError)
    try {
      parseExportFormat("rtf")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(400)
      expect((err as HttpError).code).toBe("invalid_body")
    }
    expect(parseExportFormat("pdf")).toBe("pdf")
    expect(parseExportFormat("docx")).toBe("docx")
  })

  it("unknown source kind is rejected", () => {
    expect(() => parseSourceRef({ kind: "note", id: "abc123" })).toThrow(HttpError)
    try {
      parseSourceRef({ kind: "note", id: "abc123" })
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(400)
      expect((err as HttpError).code).toBe("invalid_body")
    }
    expect(parseSourceRef({ kind: "document", id: "abc123" }).kind).toBe("document")
    expect(parseSourceRef({ kind: "draft", id: "abc123" }).kind).toBe("draft")
  })

  it("optional P1 path is absent from this slice", () => {
    const p1Path = resolve(__dirname, "../functions/src/d7/crossExam/p1Findings.ts")
    expect(existsSync(p1Path)).toBe(false)
  })
})
