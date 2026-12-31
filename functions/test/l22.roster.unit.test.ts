import { describe, expect, it } from "vitest"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"
import { buildRoster, parseRange, sheetText } from "../src/d6/roster/sheet"

describe("l22 roster sheet", () => {
  it("rejects an invalid or reversed date range", () => {
    expect(() => parseRange("2026-07-07", "2026-07-07")).not.toThrow()
    expect(() => parseRange("2026-02-30", "2026-03-01")).toThrow()
    expect(() => parseRange("2026-07-08", "2026-07-07")).toThrow()
    expect(() => parseRange("2026-07-01", "2026-07-09")).toThrow()
    expect(() => parseRange("07-07-2026", "2026-07-07")).toThrow()
  })

  it("carries initials when an appearance moves, flags clashes, and lists unmarked matters", () => {
    const sheet = buildRoster({
      from: "2026-07-07",
      to: "2026-07-07",
      groupBy: "court",
      marks: [
        { matterId: "m1", advocateId: "adv", initials: "SS", role: "lead", classification: "confidential", title: "Suit 88" },
        { matterId: "m2", advocateId: "adv", initials: "SS", role: "lead", classification: "confidential", title: "CP 12" },
        { matterId: "m3", advocateId: "adv", initials: "SS", role: "watching", classification: "internal", title: "Bail 4" },
      ],
      appearances: [
        {
          appearanceId: "a1",
          matterId: "m1",
          courtKey: "city-courts",
          court: "City Courts",
          dayKey: "2026-07-07",
          scheduledAt: "2026-07-07T04:30:00.000Z",
          scheduledMs: Date.parse("2026-07-07T04:30:00.000Z"),
          classification: "internal",
          briefHolderId: "adv",
        },
        {
          appearanceId: "a2",
          matterId: "m2",
          courtKey: "city-courts",
          court: "City Courts",
          dayKey: "2026-07-07",
          scheduledAt: "2026-07-07T06:00:00.000Z",
          scheduledMs: Date.parse("2026-07-07T06:00:00.000Z"),
          classification: "internal",
          briefHolderId: "adv",
        },
      ],
    })
    expect(sheet.groups).toHaveLength(1)
    expect(sheet.groups[0]?.label).toBe("City Courts")
    expect(sheet.groups[0]?.lineIndexes.map((index) => sheet.lines[index]?.initials)).toEqual([["SS"], ["SS"]])
    expect(sheet.unmarked.map((line) => line.matterId)).toEqual(["m3"])
    expect(sheet.clashes).toEqual([
      { advocateId: "adv", initials: "SS", dayKey: "2026-07-07", matterIds: ["m1", "m2"], appearanceIds: ["a1", "a2"] },
    ])
    const text = sheetText(sheet)
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).toContain("Suit 88 (1 advocates)")
    expect(text).toContain("Bail 4 (1 advocates)")
    expect(text).toContain("adv SS")
  })

  it("treats a canonical membership row with no active field as active", () => {
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u" })).toBe(true)
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u", active: false })).toBe(false)
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u", active: null })).toBe(false)
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u", active: "yes" })).toBe(false)
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u", active: "true" })).toBe(false)
    expect(membershipIsActive(undefined)).toBe(false)
  })
})
