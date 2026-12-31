import { describe, expect, it } from "vitest"
import { parseRange } from "../functions/src/d6/roster/sheet"

describe("l22 roster dates", () => {
  it("accepts a one-day range and rejects an unknown day", () => {
    expect(parseRange("2026-07-07", "2026-07-07")).toEqual({ from: "2026-07-07", to: "2026-07-07" })
    expect(() => parseRange("2026-13-01", "2026-13-01")).toThrow()
  })
})
