import { describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { DRAFT_FAMILIES, getDraftFamily, familySummaries } from "../src/d4/ghostWriter/families"
import { markUngrounded, originalCitationSpan } from "../src/d4/ghostWriter/ground"
import { parseCitationPins, parseIdList, sourceClassificationCeiling } from "../src/d4/ghostWriter/sources"
import { providerPrompt, renderFallback } from "../src/d4/ghostWriter/templates"
import { HUMAN_REVIEW_BANNER, REQUIRES_VERIFICATION, type GenerationSources } from "../src/d4/ghostWriter/types"

for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]

const empty: GenerationSources = {
  facts: { matterId: "m1", title: "Synthetic recovery", parties: ["Alpha", "Beta"], extra: "Cause arose on 1 January 2099." },
  vault: [],
  statutePins: [],
  citationPins: [],
}

const pinned: GenerationSources = {
  ...empty,
  citationPins: [{ citation: "PLD 2099 SC 1", locator: "p. 12" }],
  statutePins: [
    {
      pinId: "pin-151",
      sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      statuteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sectionNumber: "151",
      locator: "section 151",
      asAt: "2099-01-01",
    },
  ],
}

describe("Ghost Writer families", () => {
  it("exposes the nine drafting families bound to verified document types", () => {
    expect(DRAFT_FAMILIES.map((row) => row.id)).toEqual([
      "plaint",
      "written_statement",
      "bail_application",
      "application_cpc",
      "application_crpc",
      "legal_notice",
      "reply",
      "affidavit",
      "memo",
    ])
    expect(getDraftFamily("unknown")).toBeNull()
    expect(getDraftFamily("plaint")?.documentTypeId).toBe("civil_suit")
    expect(familySummaries()).toHaveLength(9)
  })
})

describe("Ghost Writer template fallback", () => {
  it("renders every family with the human-review banner and no invented authority", () => {
    for (const family of DRAFT_FAMILIES) {
      const out = renderFallback(family.id, empty)
      expect(out.title.length).toBeGreaterThan(0)
      expect(out.body).toContain("Human review is required")
      expect(out.body).toContain("not filed")
      expect(out.body).toContain(REQUIRES_VERIFICATION)
      expect(out.body).not.toMatch(/PLD 20\d{2}/)
    }
  })

  it("inserts only pinned authorities with locators", () => {
    const out = renderFallback("plaint", pinned)
    expect(out.body).toContain("PLD 2099 SC 1 at p. 12")
    expect(out.body).toContain("Section 151")
    expect(out.body).not.toContain("PLD 2099 SC 99")
  })

  it("the provider prompt forbids invented citations", () => {
    const prompt = providerPrompt("memo", pinned)
    expect(prompt).toContain("Never invent")
    expect(prompt).toContain("PLD 2099 SC 1 @ p. 12")
    expect(prompt).toContain("[REQUIRES VERIFICATION]")
  })
})

describe("Ghost Writer grounding", () => {
  it("keeps a pinned citation and marks an unpinned one", () => {
    const body = "The file relies on PLD 2099 SC 1 and also PLD 2099 SC 99. Section 151 and section 499 apply."
    const marked = markUngrounded(body, pinned)
    expect(marked.body).toContain("PLD 2099 SC 1")
    expect(marked.body).toContain(`PLD 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).toContain("Section 151")
    expect(marked.body).toContain(`section 499 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).not.toContain(`PLD 2099 SC 1 ${REQUIRES_VERIFICATION}`)
  })

  it("marks the original dotted span, not only the canonical form", () => {
    const body = "Counsel relies on P.L.D. 2099 SC 99 at the hearing."
    expect(originalCitationSpan(body, "PLD 2099 SC 99")).toBe("P.L.D. 2099 SC 99")
    const marked = markUngrounded(body, empty)
    expect(marked.body).toContain(`P.L.D. 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).not.toContain("PLD 2099 SC 99")
  })
})

describe("Ghost Writer source parsers", () => {
  it("refuses a pin without a locator and caps id lists", () => {
    expect(() => parseCitationPins([{ citation: "PLD 2099 SC 1" }])).toThrow()
    expect(() => parseCitationPins([{ citation: "PLD 2099 SC 1", locator: "" }])).toThrow()
    expect(parseCitationPins([{ citation: "PLD 2099 SC 1", locator: "p. 12" }])).toEqual([
      { citation: "PLD 2099 SC 1", locator: "p. 12" },
    ])
    expect(() => parseIdList(["bad/id"], "invalid_document_ids", 10)).toThrow()
  })

  it("the classification ceiling follows the strictest vault label", () => {
    expect(
      sourceClassificationCeiling("internal", {
        ...empty,
        vault: [
          { documentId: "d1", title: "A", filename: "a.pdf", classification: "confidential", excerpt: "" },
        ],
      })
    ).toBe("confidential")
  })
})

describe("Ghost Writer constants", () => {
  it("the review banner never claims a filing or a send", () => {
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).toContain("human review")
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).not.toContain("filed with the court")
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).not.toContain("whatsapp")
  })
})
