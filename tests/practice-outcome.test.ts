import { describe, expect, it } from "vitest"
import {
  approvalLockOf,
  clientIdOf,
  documentBytesMarker,
  downloadName,
  exportManifestMarker,
  extensionForMime,
  judgeStep,
  packageIdOf,
} from "@/app/practice/outcome"

const PLANTED = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo"

describe("judgeStep", () => {
  it("records a 2xx only when the expected identifier is present", () => {
    expect(judgeStep({ status: 200, body: { clientId: "c1" }, identifier: "c1" }).kind).toBe("recorded")
    expect(judgeStep({ status: 200, body: "<html>proxy</html>", identifier: null }).code).toBe("unreadable_body")
    expect(judgeStep({ status: 200, body: { ok: true, contentBase64: PLANTED }, identifier: null }).code).toBe(
      "missing_identifier"
    )
    expect(judgeStep({ status: 200, body: { draft: { status: "approved", locked: false } }, identifier: null }).kind).toBe(
      "failure"
    )
    expect(judgeStep({ status: 500, body: { error: { code: "upstream_failed" } }, identifier: null }).code).toBe(
      "upstream_failed"
    )
    expect(judgeStep({ status: 403, body: { error: { code: "forbidden" } }, identifier: null }).code).toBe("forbidden")
    expect(judgeStep({ status: 0, body: { error: { code: "request_failed" } }, identifier: null }).code).toBe(
      "request_failed"
    )
    expect(judgeStep({ status: 504, body: "gateway", identifier: null }).code).toBe("unreadable_body")
    const summary = judgeStep({ status: 200, body: { contentBase64: PLANTED }, identifier: null }).summary
    expect(summary).not.toContain(PLANTED)
    expect(summary).not.toContain("Recorded")
  })

  it("shows Missing for a 200 corpus missing body and does not call it Recorded", () => {
    const judged = judgeStep({
      status: 200,
      body: { status: "missing", reason: "unusable_confidence", sectionId: "s1" },
      identifier: "s1",
    })
    expect(judged.kind).toBe("missing")
    expect(judged.code).toBe("unusable_confidence")
    expect(judged.summary).toBe("Missing · HTTP 200 · unusable_confidence")
    expect(judged.summary).not.toContain("Recorded")
    expect(
      judgeStep({
        status: 200,
        body: { status: "missing", reason: "unusable_confidence" },
        identifier: null,
      }).kind
    ).toBe("failure")
    expect(
      judgeStep({
        status: 200,
        body: { status: "ok", sectionId: "s1" },
        identifier: "s1",
      }).kind
    ).toBe("recorded")
  })

  it("reads the identifier each step must have", () => {
    expect(clientIdOf({ clientId: "c1" })).toBe("c1")
    expect(clientIdOf("<html></html>")).toBeNull()
    expect(approvalLockOf({ draft: { draftId: "d1", status: "approved", locked: true } })).toBe("d1")
    expect(approvalLockOf({ draft: { draftId: "d1", status: "approved", locked: false } })).toBeNull()
    expect(packageIdOf({ result: { filingPackage: { id: "p1" } } })).toBe("p1")
    expect(
      exportManifestMarker({
        schema: "sikander.matter-export.v1",
        contentHash: "a".repeat(64),
        matter: { matterId: "m1" },
      })
    ).toBe("a".repeat(64))
    expect(exportManifestMarker({ schema: "sikander.matter-export.v1" })).toBeNull()
    expect(documentBytesMarker({ contentBase64: PLANTED, byteSize: 4 })).toBe("bytes")
  })

  it("keeps the stored content type in the download name", () => {
    expect(extensionForMime("text/plain")).toBe(".txt")
    expect(extensionForMime("application/pdf")).toBe(".pdf")
    expect(extensionForMime("application/octet-stream")).toBe("")
    expect(downloadName("doc_1", "text/plain")).toBe("doc_1.txt")
    expect(downloadName("doc_1", "application/octet-stream")).not.toContain(".bin")
  })
})
