import { describe, expect, it } from "vitest"
import { openCitationCursor, sealCitationCursor } from "../src/d5/citationCursor"
import { HttpError } from "../src/http/errors"

describe("citation cursors", () => {
  it("M12: a bad mac, a wrong kind, or a different query or reporter is 400", () => {
    const token = sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "SCMR", inner: "more" })
    const same = { kind: "search" as const, q: "2099 SCMR", reporter: "SCMR" }
    expect(openCitationCursor(token, same)).toBe("more")
    const refused = (run: () => string) => {
      try {
        run()
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError)
        expect((err as HttpError).status).toBe(400)
        expect((err as HttpError).code).toBe("invalid_cursor")
        return
      }
      throw new Error("expected invalid_cursor")
    }
    refused(() => openCitationCursor(token, { kind: "search", q: "2099 YLR", reporter: "SCMR" }))
    refused(() => openCitationCursor(token, { kind: "search", q: "2099 SCMR", reporter: "PLD" }))
    refused(() => openCitationCursor(token, { kind: "landmarks", q: "2099 SCMR", reporter: "SCMR" }))
    refused(() => openCitationCursor(`${token.slice(0, -1)}x`, same))
    refused(() => openCitationCursor("more", { kind: "search", q: "2099 SCMR", reporter: "" }))
  })

  it("fails closed in production when the cursor key is unset", () => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      VITEST: process.env.VITEST,
      FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
      FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
      SIKANDER_CITATION_CURSOR_KEY: process.env.SIKANDER_CITATION_CURSOR_KEY,
    }
    const restore = () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    try {
      process.env.NODE_ENV = "production"
      delete process.env.VITEST
      delete process.env.FUNCTIONS_EMULATOR
      delete process.env.FIRESTORE_EMULATOR_HOST
      delete process.env.SIKANDER_CITATION_CURSOR_KEY
      expect(() => sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "", inner: "more" })).toThrow(HttpError)
      process.env.NODE_ENV = "development"
      expect(() => sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "", inner: "more" })).toThrow(HttpError)
      process.env.FUNCTIONS_EMULATOR = "true"
      const token = sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "", inner: "more" })
      expect(openCitationCursor(token, { kind: "search", q: "2099 SCMR", reporter: "" })).toBe("more")
    } finally {
      restore()
    }
  })
})
