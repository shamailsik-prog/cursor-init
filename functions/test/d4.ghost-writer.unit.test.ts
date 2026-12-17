import { describe, expect, it } from "vitest"
import { SYSTEM_POLICIES } from "@/platform/p1/systemPolicy"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { DRAFT_FAMILIES, familiesForCourt, getDraftFamily, familySummaries } from "../src/d4/ghostWriter/families"
import { markUngrounded, originalCitationSpan, originalCitationSpans } from "../src/d4/ghostWriter/ground"
import { parseCitationPins, parseIdList, sourceClassificationCeiling } from "../src/d4/ghostWriter/sources"
import { providerPrompt, renderFallback } from "../src/d4/ghostWriter/templates"
import {
  GHOST_WRITER_PURPOSE,
  HUMAN_REVIEW_BANNER,
  REQUIRES_VERIFICATION,
  type GenerationSources,
  type StatutePinSource,
} from "../src/d4/ghostWriter/types"

for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]

const empty: GenerationSources = {
  facts: { matterId: "m1", title: "Synthetic recovery", parties: ["Alpha", "Beta"], extra: "Cause arose on 1 January 2099." },
  vault: [],
  statutePins: [],
  citationPins: [],
}

function statutePin(partial: Partial<StatutePinSource> & Pick<StatutePinSource, "sectionNumber">): StatutePinSource {
  return {
    pinId: partial.pinId ?? `pin-${partial.sectionNumber}`,
    sectionId: partial.sectionId ?? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    statuteId: partial.statuteId ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    locator: partial.locator ?? `section ${partial.sectionNumber}`,
    asAt: partial.asAt === undefined ? "2099-01-01" : partial.asAt,
    instrument: partial.instrument === undefined ? "CPC" : partial.instrument,
    orderNumber: partial.orderNumber === undefined ? null : partial.orderNumber,
    ruleNumbers: partial.ruleNumbers ?? [],
    classification: partial.classification ?? "internal",
    sectionNumber: partial.sectionNumber,
  }
}

const pinned: GenerationSources = {
  ...empty,
  citationPins: [{ citation: "PLD 2099 SC 1", locator: "p. 12", verified: true }],
  statutePins: [statutePin({ pinId: "pin-151", sectionNumber: "151" })],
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

  it("M23: CrPC applications are offered on District matters and withheld on High Court matters", () => {
    const shc = familiesForCourt("SHC").map((row) => row.id)
    expect(shc).toContain("plaint")
    expect(shc).toContain("memo")
    expect(shc).not.toContain("application_crpc")
    const district = familiesForCourt("DSJ_KHI_EAST").map((row) => row.id)
    expect(district).toContain("application_crpc")
    expect(district).toContain("bail_application")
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
    expect(out.body).toContain("Section 151 CPC")
    expect(out.body).not.toContain("PLD 2099 SC 99")
  })

  it("M04: a free-text case pin that is not on citation_pins is tagged and is never described as pinned", () => {
    const fake: GenerationSources = {
      ...empty,
      citationPins: [{ citation: "Fake Citation XYZ 1999", locator: "p. 1", verified: false }],
    }
    const out = renderFallback("memo", fake)
    expect(out.body).toContain("Fake Citation XYZ 1999")
    expect(out.body).toContain(REQUIRES_VERIFICATION)
    expect(out.body).not.toContain("as pinned on this matter")
    const marked = markUngrounded("The file relies on Fake Citation XYZ 1999 as pinned on this matter.", fake)
    expect(marked.body).toContain(`Fake Citation XYZ 1999 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).toContain("as pinned on this matter")
  })

  it("the bail template tags the no-prior-antecedents line", () => {
    const out = renderFallback("bail_application", empty)
    expect(out.body).toContain(`no prior antecedents on the matter file. ${REQUIRES_VERIFICATION}`)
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
    const body = "The file relies on PLD 2099 SC 1 and also PLD 2099 SC 99. Section 151 CPC and section 499 CPC apply."
    const marked = markUngrounded(body, pinned)
    expect(marked.body).toContain("PLD 2099 SC 1")
    expect(marked.body).toContain(`PLD 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).toContain("Section 151 CPC")
    expect(marked.body).toContain(`section 499 CPC ${REQUIRES_VERIFICATION}`)
    expect(marked.body).not.toContain(`PLD 2099 SC 1 ${REQUIRES_VERIFICATION}`)
  })

  it("marks the original dotted span, not only the canonical form", () => {
    const body = "Counsel relies on P.L.D. 2099 SC 99 at the hearing."
    expect(originalCitationSpan(body, "PLD 2099 SC 99")).toBe("P.L.D. 2099 SC 99")
    const marked = markUngrounded(body, empty)
    expect(marked.body).toContain(`P.L.D. 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(marked.body).not.toContain("PLD 2099 SC 99")
  })

  it("M06: every occurrence of an unpinned case citation is tagged", () => {
    const body = "First PLD 2099 SC 99 and again PLD 2099 SC 99 before the court."
    expect(originalCitationSpans(body, "PLD 2099 SC 99").length).toBeGreaterThan(0)
    const marked = markUngrounded(body, empty)
    const hits = marked.body.split(`PLD 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(hits.length - 1).toBe(2)
  })

  it("tags u/s 497 CrPC unless a CrPC s.497 pin is present", () => {
    const body = "The Applicant seeks bail u/s 497 CrPC."
    const unpinned = markUngrounded(body, empty)
    expect(unpinned.body).toContain(`u/s 497 CrPC ${REQUIRES_VERIFICATION}`)
    const grounded = markUngrounded(body, {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "497", instrument: "CrPC" })],
    })
    expect(grounded.body).toContain("u/s 497 CrPC")
    expect(grounded.body).not.toContain(`u/s 497 CrPC ${REQUIRES_VERIFICATION}`)
  })

  it("tags u/s 302 PPC unless a PPC s.302 pin is present", () => {
    const body = "The FIR alleges an offence u/s 302 PPC."
    const unpinned = markUngrounded(body, empty)
    expect(unpinned.body).toContain(`u/s 302 PPC ${REQUIRES_VERIFICATION}`)
    const grounded = markUngrounded(body, {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "302", instrument: "PPC" })],
    })
    expect(grounded.body).not.toContain(`u/s 302 PPC ${REQUIRES_VERIFICATION}`)
  })

  it("tags Article 199 unless a Constitution art.199 pin is present", () => {
    const body = "This petition invokes Article 199."
    const unpinned = markUngrounded(body, empty)
    expect(unpinned.body).toContain(`Article 199 ${REQUIRES_VERIFICATION}`)
    const grounded = markUngrounded(body, {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "199", instrument: "constitution" })],
    })
    expect(grounded.body).not.toContain(`Article 199 ${REQUIRES_VERIFICATION}`)
  })

  it("tags Order XXXIX Rules 1 and 2 CPC unless that order-and-rule pin is present", () => {
    const body = "The Plaintiff seeks an injunction under Order XXXIX Rules 1 and 2 CPC."
    const unpinned = markUngrounded(body, empty)
    expect(unpinned.body).toContain(`Order XXXIX Rules 1 and 2 CPC ${REQUIRES_VERIFICATION}`)
    const grounded = markUngrounded(body, {
      ...empty,
      statutePins: [
        statutePin({
          sectionNumber: "39",
          instrument: "CPC",
          orderNumber: "39",
          ruleNumbers: ["1", "2"],
        }),
      ],
    })
    expect(grounded.body).not.toContain(`Order XXXIX Rules 1 and 2 CPC ${REQUIRES_VERIFICATION}`)
  })

  it("M05: a section number without its statute does not ground a different instrument, and Section 497 PPC is not grounded by a CrPC s.497 pin", () => {
    const crpcOnly: GenerationSources = {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "497", instrument: "CrPC" })],
    }
    const ppcMention = markUngrounded("Counsel relies on Section 497 PPC.", crpcOnly)
    expect(ppcMention.body).toBe(`Counsel relies on Section 497 PPC ${REQUIRES_VERIFICATION}.`)
    const bare = markUngrounded("Counsel relies on Section 497.", crpcOnly)
    expect(bare.body).toBe(`Counsel relies on Section 497 ${REQUIRES_VERIFICATION}.`)
    const matching = markUngrounded("Counsel relies on Section 497 CrPC.", crpcOnly)
    expect(matching.body).toBe("Counsel relies on Section 497 CrPC.")
  })

  it("MED-1: an ungrounded prefix does not splice a grounded u/s 497 CrPC", () => {
    const sources: GenerationSources = {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "497", instrument: "CrPC" })],
      citationPins: [{ citation: "u/s 49", locator: "p. 1", verified: false }],
    }
    expect(markUngrounded("u/s 497 CrPC", sources).body).toBe("u/s 497 CrPC")
    expect(markUngrounded("u/s 497 CrPC and u/s 49", sources).body).toBe(`u/s 497 CrPC and u/s 49 ${REQUIRES_VERIFICATION}`)
  })

  it("MED-1: an ungrounded PLD 2099 SC 1 does not splice a grounded PLD 2099 SC 12", () => {
    const sources: GenerationSources = {
      ...empty,
      citationPins: [
        { citation: "PLD 2099 SC 12", locator: "p. 1", verified: true },
        { citation: "PLD 2099 SC 1", locator: "p. 2", verified: false },
      ],
    }
    expect(markUngrounded("PLD 2099 SC 12", sources).body).toBe("PLD 2099 SC 12")
    expect(markUngrounded("PLD 2099 SC 12 and PLD 2099 SC 1", sources).body).toBe(
      `PLD 2099 SC 12 and PLD 2099 SC 1 ${REQUIRES_VERIFICATION}`
    )
  })

  it("MED-1: an ungrounded Article 19 does not splice a grounded Article 199", () => {
    const sources: GenerationSources = {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "199", instrument: "constitution" })],
    }
    expect(markUngrounded("Article 199", sources).body).toBe("Article 199")
    expect(markUngrounded("Article 199 and Article 19", sources).body).toBe(`Article 199 and Article 19 ${REQUIRES_VERIFICATION}`)
  })

  it("MED-1: overlapping ungrounded spans keep the longest match", () => {
    const marked = markUngrounded("Counsel cites PLD 2099 SC 99.", empty)
    expect(marked.body).toBe(`Counsel cites PLD 2099 SC 99 ${REQUIRES_VERIFICATION}.`)
    expect(marked.body).not.toBe(`Counsel cites PLD 2099 SC 9 ${REQUIRES_VERIFICATION}9.`)
    const both = markUngrounded("u/s 497 CrPC", empty)
    expect(both.body).toBe(`u/s 497 CrPC ${REQUIRES_VERIFICATION}`)
    expect(both.body).not.toBe(`u/s 49 ${REQUIRES_VERIFICATION}7 CrPC`)
  })

  it("MED-1: every repeated ungrounded occurrence is tagged", () => {
    const body = "First u/s 49 CrPC and again u/s 49 CrPC."
    expect(markUngrounded(body, empty).body).toBe(
      `First u/s 49 CrPC ${REQUIRES_VERIFICATION} and again u/s 49 CrPC ${REQUIRES_VERIFICATION}.`
    )
    const cites = "First PLD 2099 SC 99 and again PLD 2099 SC 99."
    expect(markUngrounded(cites, empty).body).toBe(
      `First PLD 2099 SC 99 ${REQUIRES_VERIFICATION} and again PLD 2099 SC 99 ${REQUIRES_VERIFICATION}.`
    )
  })

  it("R4 MED-1: hyphenated and sub-clause suffixes stay on the section token", () => {
    const sources: GenerationSources = {
      ...empty,
      statutePins: [
        statutePin({ sectionNumber: "489-F", instrument: "PPC" }),
        statutePin({ sectionNumber: "22-A", instrument: "CrPC" }),
        statutePin({ sectionNumber: "10-A", instrument: "constitution" }),
        statutePin({ sectionNumber: "9(c)", instrument: "CNSA" }),
        statutePin({ sectionNumber: "302(b)", instrument: "PPC" }),
      ],
    }
    expect(markUngrounded("Section 489-F PPC", sources).body).toBe("Section 489-F PPC")
    expect(markUngrounded("Section 22-A CrPC", sources).body).toBe("Section 22-A CrPC")
    expect(markUngrounded("Section 10-A Constitution", sources).body).toBe("Section 10-A Constitution")
    expect(markUngrounded("u/s 9(c) CNSA", sources).body).toBe("u/s 9(c) CNSA")
    expect(markUngrounded("u/s 302(b) PPC", sources).body).toBe("u/s 302(b) PPC")
    expect(markUngrounded("Section 489-F PPC", empty).body).toBe(`Section 489-F PPC ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("Section 22-A CrPC", empty).body).toBe(`Section 22-A CrPC ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("Section 10-A Constitution", empty).body).toBe(`Section 10-A Constitution ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("u/s 9(c) CNSA", empty).body).toBe(`u/s 9(c) CNSA ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("u/s 302(b) PPC", empty).body).toBe(`u/s 302(b) PPC ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("Section 489-F PPC", empty).body).not.toContain(`Section 489 ${REQUIRES_VERIFICATION}`)
    expect(markUngrounded("u/s 9(c) CNSA", empty).body).not.toContain(`u/s 9 ${REQUIRES_VERIFICATION}`)
  })

  it("R4 MED-1: a bare Section 302 does not split a pinned Section 302 PPC", () => {
    const sources: GenerationSources = {
      ...empty,
      statutePins: [statutePin({ sectionNumber: "302", instrument: "PPC" })],
    }
    expect(markUngrounded("Section 302 PPC and Section 302.", sources).body).toBe(
      `Section 302 PPC and Section 302 ${REQUIRES_VERIFICATION}.`
    )
    expect(markUngrounded("Section 302 PPC and Section 302.", sources).body).not.toContain(
      `Section 302 ${REQUIRES_VERIFICATION} PPC`
    )
  })

  it("R4 MED-2: comma, slash and and-separated section lists tag every ungrounded section", () => {
    expect(markUngrounded("Sections 324, 302 and 34 PPC", empty).body).toBe(
      `Sections 324 ${REQUIRES_VERIFICATION}, 302 ${REQUIRES_VERIFICATION} and 34 PPC ${REQUIRES_VERIFICATION}`
    )
    expect(markUngrounded("u/s 302/34 PPC", empty).body).toBe(
      `u/s 302 ${REQUIRES_VERIFICATION}/34 PPC ${REQUIRES_VERIFICATION}`
    )
    expect(markUngrounded("Articles 4, 9 and 10-A", empty).body).toBe(
      `Articles 4 ${REQUIRES_VERIFICATION}, 9 ${REQUIRES_VERIFICATION} and 10-A ${REQUIRES_VERIFICATION}`
    )
    expect(markUngrounded("Sections 22-A and 22-B CrPC", empty).body).toBe(
      `Sections 22-A ${REQUIRES_VERIFICATION} and 22-B CrPC ${REQUIRES_VERIFICATION}`
    )
  })

  it("R4 MED-2: a fully pinned section list is not tagged", () => {
    const sources: GenerationSources = {
      ...empty,
      statutePins: [
        statutePin({ sectionNumber: "324", instrument: "PPC" }),
        statutePin({ sectionNumber: "302", instrument: "PPC" }),
        statutePin({ sectionNumber: "34", instrument: "PPC" }),
      ],
    }
    expect(markUngrounded("Sections 324, 302 and 34 PPC", sources).body).toBe("Sections 324, 302 and 34 PPC")
  })
})

describe("Ghost Writer source parsers", () => {
  it("refuses a pin without a locator and caps id lists", () => {
    expect(() => parseCitationPins([{ citation: "PLD 2099 SC 1" }])).toThrow()
    expect(() => parseCitationPins([{ citation: "PLD 2099 SC 1", locator: "" }])).toThrow()
    expect(parseCitationPins([{ citation: "PLD 2099 SC 1", locator: "p. 12" }])).toEqual([
      { citation: "PLD 2099 SC 1", locator: "p. 12", verified: false },
    ])
    expect(() => parseIdList(["bad/id"], "invalid_document_ids", 10)).toThrow()
    expect(() => parseIdList(Array.from({ length: 11 }, (_, i) => `id${i}`), "invalid_document_ids", 10)).toThrow()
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

  it("a statute-pin classification raises the ceiling", () => {
    expect(
      sourceClassificationCeiling("internal", {
        ...empty,
        statutePins: [statutePin({ sectionNumber: "151", classification: "privileged" })],
      })
    ).toBe("privileged")
  })
})

describe("Ghost Writer P1 purpose", () => {
  it("M17: ghost-writer is a prose purpose, not the committee JSON contract", () => {
    expect(GHOST_WRITER_PURPOSE).toBe("ghost-writer")
    const text = SYSTEM_POLICIES["ghost-writer"].text
    expect(text).toContain("continuous prose")
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).not.toContain("Reply with one JSON object and nothing else")
    expect(text).not.toMatch(/\{"sections"/)
    expect(SYSTEM_POLICIES["committee-brain"].text).toContain("Reply with one JSON object and nothing else")
  })
})

describe("Ghost Writer constants", () => {
  it("the review banner never claims a filing or a send", () => {
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).toContain("human review")
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).not.toContain("filed with the court")
    expect(HUMAN_REVIEW_BANNER.toLowerCase()).not.toContain("whatsapp")
  })
})
