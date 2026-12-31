import { describe, expect, it } from "vitest"
import { buildRoster, parseRange } from "../functions/src/d6/roster/sheet"

describe("l22 roster dates", () => {
  it("accepts a one-day range and rejects an unknown day", () => {
    expect(parseRange("2026-07-07", "2026-07-07")).toEqual({ from: "2026-07-07", to: "2026-07-07" })
    expect(() => parseRange("2026-13-01", "2026-13-01")).toThrow()
  })

  it("lists each advocate once when 401 marks share 501 appearances", () => {
    const marks = Array.from({ length: 401 }, (_, i) => ({
      matterId: "matter-scale",
      advocateId: `adv-${i}`,
      initials: "SC",
      role: "lead",
      classification: "confidential",
      title: "Scale matter",
    }))
    const appearances = Array.from({ length: 501 }, (_, i) => ({
      appearanceId: `app-${i}`,
      matterId: "matter-scale",
      courtKey: "city-courts",
      court: "City Courts",
      dayKey: "2026-07-07",
      scheduledAt: "2026-07-07T04:30:00.000Z",
      scheduledMs: Date.parse("2026-07-07T04:30:00.000Z"),
      classification: "internal",
      briefHolderId: "adv-0",
    }))
    const sheet = buildRoster({ from: "2026-07-07", to: "2026-07-07", marks, appearances, groupBy: "associate" })
    const encoded = JSON.stringify(sheet)
    expect(sheet.advocates).toHaveLength(401)
    expect(sheet.lines).toHaveLength(501)
    expect(sheet.lines[0]?.advocateIds).toHaveLength(401)
    expect(sheet.lines[0]?.initials).toHaveLength(401)
    expect(encoded.length).toBeGreaterThan(1000)
    expect(JSON.parse(encoded).advocates).toHaveLength(401)
    expect(sheet.groups).toHaveLength(401)
  })
})
