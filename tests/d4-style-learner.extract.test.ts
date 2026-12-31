import { describe, expect, it } from "vitest"
import { extractStyleFeatures, mergeStyleFeatures } from "../functions/src/d4/styleLearner/extract"

const SAMPLE = `IN THE HIGH COURT OF SINDH AT KARACHI

1. FACTS
First paragraph with two sentences. Second sentence here.

2. GROUNDS
(a) That the applicant is law-abiding.
(b) That the FIR is mala fide.

Prayer is granted.

Respectfully submitted.`

describe("style learner extract", () => {
  it("extracts closed heading slots, lengths, numbering enums and open/close slots only", () => {
    const features = extractStyleFeatures(SAMPLE)
    expect(features.headingOrder).toContain("facts")
    expect(features.headingOrder).toContain("grounds")
    expect(features.headingOrder.some((h) => h.includes("MUHAMMAD"))).toBe(false)
    expect(JSON.stringify(features)).not.toContain("IN THE HIGH COURT")
    expect(features.lengths.paragraphCount).toBeGreaterThan(2)
    expect(features.lengths.sentenceCount).toBeGreaterThan(3)
    expect(features.numbering.styles).toEqual(expect.arrayContaining(["decimal_section", "paren_lower_alpha"]))
    expect(features.openClose.openingSlots.length).toBeGreaterThan(0)
    expect(features.openClose.closingSlots).toEqual(expect.arrayContaining(["respectful_submitted"]))
  })

  it("maps party-style headings to other only and never emits h_ ids", () => {
    const features = extractStyleFeatures(`TARIQ MAHMOOD V. THE STATE

1. FACTS
Synthetic body.`)
    expect(features.headingOrder).toContain("other")
    expect(features.headingOrder).not.toContain("TARIQ MAHMOOD V. THE STATE")
    expect(JSON.stringify(features)).not.toMatch(/h_[0-9a-f]+/)
  })

  it("merges bundles without storing bodies", () => {
    const a = extractStyleFeatures("1. INTRO\nShort.")
    const b = extractStyleFeatures("2. PRAYER\nLonger second paragraph.\n\nWith spacing.")
    const merged = mergeStyleFeatures([a, b])
    expect(merged.headingOrder.length).toBeGreaterThan(0)
    expect(merged.lengths.paragraphCount).toBe(a.lengths.paragraphCount + b.lengths.paragraphCount)
    expect(JSON.stringify(merged)).not.toMatch(/Short\.|Longer second/)
  })
})