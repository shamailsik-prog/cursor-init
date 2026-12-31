import { describe, expect, it } from "vitest"
import { markUnverified, runDeterministicCritique } from "../src/d4/draftCritique/engine"
import { draftCritiqueId } from "../src/d4/draftCritique/ids"
import { ADVISORY_BANNER, REQUIRES_VERIFICATION, SUPPORTED_REASON } from "../src/d4/draftCritique/types"

describe("L11.1 draft critique engine", () => {
  it("names missing sections and ties contentions to quoted passages", () => {
    const text = [
      "IN THE HIGH COURT",
      "",
      "That the petitioner is entitled to relief because the order is unlawful.",
      "",
      "That the petitioner is entitled to relief because the order is unlawful.",
    ].join("\n")
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    expect(result.advisory).toBe(ADVISORY_BANNER)
    expect(result.gaps.length).toBeGreaterThan(0)
    expect(result.gaps[0]?.section.length).toBeGreaterThan(0)
    expect(result.gaps[0]?.reason).toBe(`The draft does not contain the expected section "${result.gaps[0]?.section}".`)
    expect(result.gaps.some((row) => row.section === "impugned Order Or Act")).toBe(true)
    expect(result.contentions.length).toBeGreaterThan(0)
    expect(result.contentions[0]?.passage.quote).toContain("That the petitioner")
    expect(["supported", "weak", "unsupported"]).toContain(result.contentions[0]?.mark)
    expect(result.repetitions.length).toBeGreaterThan(0)
    expect(result.readiness.verdict).toBe("not_ready")
  })

  it("marks a contention supported only from draft text, and tags citation-like suggestions", () => {
    const text = "That the applicant was arrested on 01.02.2024 under Annexure A."
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    const supported = result.contentions.find((row) => row.mark === "supported")
    expect(supported?.reason).toBe(SUPPORTED_REASON)
    expect(supported?.passage.quote).toContain("01.02.2024")
    expect(markUnverified("Relief under section 497")).toBe(`Relief under section 497 ${REQUIRES_VERIFICATION}`)
    expect(markUnverified("plain drafting note")).toBe("plain drafting note")
    expect(markUnverified("Relief under section 497")).toBe(`Relief under section 497 ${REQUIRES_VERIFICATION}`)
    expect(markUnverified("Relief under section 497").includes("49[REQUIRES")).toBe(false)
  })

  it("flags inconsistent dates and amounts", () => {
    const text = "The notice dated 01.02.2024 demands Rs 1000. A later notice dated 03.04.2024 demands Rs 2500."
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    expect(result.inconsistencies.some((row) => row.kind === "date")).toBe(true)
    expect(result.inconsistencies.some((row) => row.kind === "amount")).toBe(true)
  })

  it("builds a stable critique id without slashes", () => {
    const id = draftCritiqueId("firm-a", "nonce-1")
    expect(id).toMatch(/^[a-f0-9]{32}$/)
    expect(id.includes("/")).toBe(false)
  })
})
