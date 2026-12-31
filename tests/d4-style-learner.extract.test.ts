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
  it("extracts heading order, lengths, numbering and open/close shapes", () => {
    const features = extractStyleFeatures(SAMPLE)
    expect(features.headingOrder).toContain("FACTS")
    expect(features.headingOrder).toContain("GROUNDS")
    expect(features.lengths.paragraphCount).toBeGreaterThan(2)
    expect(features.lengths.sentenceCount).toBeGreaterThan(3)
    expect(features.numbering.styles).toEqual(expect.arrayContaining(["1.", "(a)"]))
    expect(features.openClose.openings[0]).toContain("[TERM]")
    expect(features.sampleExcerpt).toContain("IN THE")
  })

  it("merges bundles without storing bodies", () => {
    const a = extractStyleFeatures("1. INTRO\nShort.")
    const b = extractStyleFeatures("2. PRAYER\nLonger second paragraph.\n\nWith spacing.")
    const merged = mergeStyleFeatures([a, b])
    expect(merged.headingOrder.length).toBeGreaterThan(0)
    expect(merged.lengths.paragraphCount).toBe(a.lengths.paragraphCount + b.lengths.paragraphCount)
  })
})