import { describe, expect, it } from "vitest"
import { openCitationCursor, sealCitationCursor } from "../src/d5/citationCursor"
import { HttpError } from "../src/http/errors"

describe("citation cursors", () => {
  it("rejects a cursor that was sealed for a different query or kind", () => {
    const token = sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "SCMR", inner: "more" })
    expect(openCitationCursor(token, { kind: "search", q: "2099 SCMR", reporter: "SCMR" })).toBe("more")
    expect(() => openCitationCursor(token, { kind: "search", q: "2099 YLR", reporter: "SCMR" })).toThrow(HttpError)
    expect(() => openCitationCursor(token, { kind: "landmarks", q: "2099 SCMR", reporter: "SCMR" })).toThrow(HttpError)
    expect(() => openCitationCursor(`${token.slice(0, -1)}x`, { kind: "search", q: "2099 SCMR", reporter: "SCMR" })).toThrow(HttpError)
    expect(() => openCitationCursor("more", { kind: "search", q: "2099 SCMR", reporter: "" })).toThrow(HttpError)
  })
})
