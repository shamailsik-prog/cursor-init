/**
 * L3.5 Unreported Judgments — deterministic extract and hash. Synthetic text only. No provider keys.
 */
import { describe, expect, it } from "vitest"
import { extractJudgmentMeta } from "../src/d5/unreported/extract"
import { judgmentTextHash, normalizeJudgmentText } from "../src/d5/unreported/hash"
import { formatUnreportedCitation } from "../src/d5/unreported/citation"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"

describe("L3.5 extractJudgmentMeta", () => {
  it("extracts parties, court, date, case number and coram from synthetic paste", () => {
    const text = [
      "Ali Khan versus State",
      "IN THE LAHORE HIGH COURT",
      "Crl. Appeal No. 12 of 2024",
      "Dated: 31st December, 2024",
      "CORAM: Hon'ble Mr. Justice Synthetic",
      "JUDGMENT",
      "This is synthetic unreported text for tests only.",
    ].join("\n")
    const meta = extractJudgmentMeta(text)
    expect(meta.parties).toEqual(["Ali Khan", "State"])
    expect(meta.court?.toLowerCase()).toContain("lahore high court")
    expect(meta.caseNumber).toMatch(/12 of 2024/i)
    expect(meta.decisionDate).toMatch(/31st December, 2024/)
    expect(meta.coram?.toLowerCase()).toContain("synthetic")
  })

  it("leaves missing metadata blank rather than inventing a reporter citation", () => {
    const meta = extractJudgmentMeta("A short synthetic paragraph with no caption at all.")
    expect(meta.parties).toEqual([])
    expect(meta.court).toBeNull()
    expect(meta.decisionDate).toBeNull()
    expect(meta.caseNumber).toBeNull()
    expect(meta.coram).toBeNull()
  })
})

describe("L3.5 text hash", () => {
  it("collapses whitespace so duplicate paste matches", () => {
    const a = judgmentTextHash("Hello   world\n\nCase")
    const b = judgmentTextHash("hello world case")
    expect(a).toBe(b)
    expect(normalizeJudgmentText("  A  B ")).toBe("a b")
  })
})

describe("L3.5 unreported citation provenance", () => {
  it("labels source = unreported, marks verification, and never invents a reporter cite", () => {
    const text = formatUnreportedCitation({
      title: "Synthetic caption",
      parties: ["Ali Khan", "State"],
      court: "Lahore High Court",
      decisionDate: "31 December 2024",
      caseNumber: "Crl. Appeal No. 12 of 2024",
      coram: "Hon'ble Mr. Justice Synthetic",
    })
    expect(text).toContain("(unreported)")
    expect(text).toContain("source = unreported")
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).not.toMatch(/\bPLD\b/)
    expect(text).not.toMatch(/\bSCMR\b/)
    expect(text).not.toMatch(/\bPLJ\b/)
  })

  it("omits blank metadata rather than filling a reporter citation", () => {
    const text = formatUnreportedCitation({
      title: "Untitled",
      parties: [],
      court: null,
      decisionDate: null,
      caseNumber: null,
      coram: null,
    })
    expect(text).toBe("Untitled (unreported)\nsource = unreported\n[REQUIRES VERIFICATION]")
  })
})

describe("L3.5 membershipIsActive reuse", () => {
  it("treats a canonical membership row with no active field as active", () => {
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u" })).toBe(true)
  })

  it("denies when active is present and not true", () => {
    expect(membershipIsActive({ active: false })).toBe(false)
    expect(membershipIsActive({ active: null })).toBe(false)
    expect(membershipIsActive({ active: "yes" })).toBe(false)
    expect(membershipIsActive({ active: "true" })).toBe(false)
    expect(membershipIsActive(undefined)).toBe(false)
  })
})
