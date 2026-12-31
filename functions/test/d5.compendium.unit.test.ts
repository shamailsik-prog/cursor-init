import { describe, expect, it } from "vitest"
import {
  corpusExtract,
  emptyNote,
  groundAuthority,
  markNoteProse,
  markUnresolvedProse,
  maxClassification,
  mergeAuthorities,
  neverLower,
  renderCompendiumBody,
  REQUIRES_VERIFICATION,
  resolvedCitations,
  treatmentFlag,
  unresolvableRowLabel,
} from "../src/d5/compendium/assemble"
import { compendiumId, compendiumVersionId } from "../src/d5/compendium/ids"
import type { CompendiumAuthority } from "../src/d5/compendium/types"

function auth(partial: Partial<CompendiumAuthority> & Pick<CompendiumAuthority, "citation">): CompendiumAuthority {
  return {
    order: 0,
    source: "research_note",
    corpusId: null,
    court: null,
    decisionDate: null,
    treatment: "OK",
    treatmentFlag: null,
    locator: partial.citation,
    extract: null,
    classification: "internal",
    ...partial,
  }
}

describe("Module 20 assembly", () => {
  it("flags overruled and doubted treatments and leaves followed authorities unflagged", () => {
    expect(treatmentFlag("OVERRULED")).toBe("overruled")
    expect(treatmentFlag("doubted by later bench")).toBe("doubted")
    expect(treatmentFlag("UNVERIFIED")).toBe("unverified")
    expect(treatmentFlag("OK")).toBe(null)
    expect(treatmentFlag("VERIFIED")).toBe(null)
    expect(treatmentFlag("DISTINGUISHED")).toBe(null)
    expect(treatmentFlag("FOLLOWED")).toBe(null)
  })

  it("never lowers a stored classification on rebuild", () => {
    expect(neverLower("privileged", "internal")).toBe("privileged")
    expect(neverLower("internal", "privileged")).toBe("privileged")
    expect(neverLower(null, "confidential")).toBe("confidential")
    expect(maxClassification("public", "internal", "privileged")).toBe("privileged")
  })

  it("withdrawn or unresolvable authorities fail closed to at least privileged", () => {
    expect(unresolvableRowLabel(null)).toBe("privileged")
    expect(unresolvableRowLabel("internal")).toBe("privileged")
    expect(unresolvableRowLabel("privileged")).toBe("privileged")
    expect(unresolvableRowLabel("confidential")).toBe("privileged")
  })

  it("grounds only corpus-resolved authorities; a locator or pin citation is not enough", () => {
    const marked = groundAuthority(auth({ citation: "ungrounded-synth", locator: "", corpusId: null }))
    expect(marked.locator).toBe(REQUIRES_VERIFICATION)
    expect(marked.extract).toContain(REQUIRES_VERIFICATION)
    const pin = groundAuthority(auth({ citation: "2099 SCMR 4401", locator: "2099 SCMR 4401", corpusId: null }))
    expect(pin.locator).toBe(REQUIRES_VERIFICATION)
    expect(pin.extract).toContain(REQUIRES_VERIFICATION)
    const ok = groundAuthority(
      auth({ citation: "2099 SCMR 4401", locator: "2099 SCMR 4401", corpusId: "11111111-1111-4111-8111-111111111111" })
    )
    expect(ok.locator).toBe("2099 SCMR 4401")
    expect(ok.extract).toBe(null)
  })

  it("marks citation-like note prose that did not resolve to a corpus id", () => {
    const resolved = resolvedCitations([
      auth({ citation: "2099 SCMR 4401", locator: "2099 SCMR 4401", corpusId: "11111111-1111-4111-8111-111111111111" }),
    ])
    expect(markUnresolvedProse("Leading case is 2099 SCMR 4401 on bail.", resolved)).toBe("Leading case is 2099 SCMR 4401 on bail.")
    expect(markUnresolvedProse("Contrast PLD 2099 SC 77 which is not in the library.", resolved)).toBe(
      `Contrast PLD 2099 SC 77 ${REQUIRES_VERIFICATION} which is not in the library.`
    )
    expect(markUnresolvedProse("Bare discussion of section 497.", resolved)).toBe("Bare discussion of section 497.")
  })

  it.each([
    ["prefix page does not inherit 4401", "2099 SCMR 4401", "See 2099 SCMR 440 here.", true],
    ["suffix page does not inherit 4401", "2099 SCMR 4401", "See 2099 SCMR 44010 here.", true],
    ["court-page does not inherit SC 5", "PLD 2099 SC 5", "See PLD 2099 SC 55 here.", true],
    ["year-first PLD", "2099 SCMR 4401", "Contrast 2099 PLD 7777 in the note.", true],
    ["year-first PCrLJ", "2099 SCMR 4401", "See 2099 PCrLJ 12.", true],
    ["AIR reporter", "2099 SCMR 4401", "See AIR 2099 SC 1.", true],
    ["KLR reporter", "2099 SCMR 4401", "See 2099 KLR 23.", true],
    ["parenthetical court matches SC", "PLD 2099 SC 5", "See PLD 2099 (SC) 5.", false],
    ["Lahore with trailing period", "PLD 2099 Lah 2222", "See PLD 2099 Lah. 2222.", false],
    ["spaced PLD letters", "PLD 2099 SC 5", "See P L D 2099 SC 5.", false],
    ["comma after PLD", "PLD 2099 SC 5", "See PLD, 2099 SC 5.", false],
    ["fullwidth digits", "2099 SCMR 4401", "See ２０９９ SCMR ４４４４.", true],
    ["arabic-indic digits", "2099 SCMR 4401", "See ٢٠٩٩ YLR ٣٣٣٣.", true],
    ["extended arabic-indic digits", "2099 SCMR 4401", "See ۲۰۹۹ YLR ۳۳۳۳.", true],
    ["resolved year-first is unmarked", "2099 SCMR 4401", "Leading case is 2099 SCMR 4401 on bail.", false],
    ["resolved reporter-first is unmarked", "PLD 2099 SC 5", "See PLD 2099 SC 5.", false],
  ])("scanner %s", (_label, resolvedCite, prose, marked) => {
    const resolved = resolvedCitations([auth({ citation: resolvedCite, corpusId: "11111111-1111-4111-8111-111111111111" })])
    const out = markUnresolvedProse(prose, resolved) ?? ""
    if (marked) expect(out).toContain(REQUIRES_VERIFICATION)
    else expect(out).not.toContain(REQUIRES_VERIFICATION)
  })

  it("scans settledPosition, area, forum, statutes.line and limitations", () => {
    const resolved = resolvedCitations([
      auth({ citation: "2099 SCMR 4401", corpusId: "11111111-1111-4111-8111-111111111111" }),
    ])
    const note = emptyNote("Whether bail is grantable under section 497?")
    note.settledPosition = "The High Court applied 2099 YLR 3333."
    note.area = "Bail. PLD 2099 Lah 2222."
    note.forum = "Lahore. 2099 SCMR 1212."
    note.statutes = [
      {
        reference: "s. 497 CrPC",
        asAtEdition: "Edition citing 2099 CLC 88.",
        corpusId: null,
        line: "As read with 2099 CLC 88.",
      },
    ]
    note.limitations = ["Do not treat 2099 PLD 7777 as settled."]
    const marked = markNoteProse(note, resolved)
    expect(marked.settledPosition).toContain(REQUIRES_VERIFICATION)
    expect(marked.area).toContain(REQUIRES_VERIFICATION)
    expect(marked.forum).toContain(REQUIRES_VERIFICATION)
    expect(marked.statutes[0]?.line).toContain(REQUIRES_VERIFICATION)
    expect(marked.statutes[0]?.asAtEdition).toContain(REQUIRES_VERIFICATION)
    expect(marked.limitations[0]).toContain(REQUIRES_VERIFICATION)
    expect(renderCompendiumBody("Research Compendium", marked, [])).toContain(REQUIRES_VERIFICATION)
  })

  it("takes extracts from corpus text only and drops empty fragments", () => {
    expect(corpusExtract("Headnote ratio.", "Summary.", "Full")).toBe("Headnote ratio.")
    expect(corpusExtract(null, "  Summary line  ", null)).toBe("Summary line")
    expect(corpusExtract(null, null, "")).toBe(null)
    expect(corpusExtract("   ", "\n", null)).toBe(null)
  })

  it("deduplicates note citations and pins by corpus id then citation", () => {
    const merged = mergeAuthorities(
      [auth({ citation: "2099 SCMR 4401", corpusId: "11111111-1111-4111-8111-111111111111" })],
      [
        auth({
          citation: "2099 SCMR 4401",
          corpusId: "11111111-1111-4111-8111-111111111111",
          source: "citation_pin",
        }),
        auth({ citation: "2099 CLC 12", corpusId: "33333333-3333-4333-8333-333333333333", source: "citation_pin" }),
      ]
    )
    expect(merged.map((row) => row.citation)).toEqual(["2099 SCMR 4401", "2099 CLC 12"])
    expect(merged[0]?.order).toBe(1)
    expect(merged[1]?.order).toBe(2)
  })

  it("stable id is unique per firm/matter/note and versions are sequential", () => {
    const a = compendiumId("firm-a", "matter-1", "note-1")
    const b = compendiumId("firm-a", "matter-1", "note-2")
    const c = compendiumId("firm-b", "matter-1", "note-1")
    expect(a).toMatch(/^cmp_[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
    expect(compendiumVersionId(a, 2)).toBe(`${a}_2`)
  })

  it("renders a numbered note without inventing a position or a citation", () => {
    const note = emptyNote("Whether bail is grantable under section 497?")
    const body = renderCompendiumBody("Research Compendium", note, [
      auth({
        order: 1,
        citation: "2099 SCMR 4401",
        court: "Supreme Court",
        decisionDate: "2099-06-01",
        locator: "2099 SCMR 4401",
        extract: "Bail under section 497 CrPC.",
        treatmentFlag: "overruled",
        treatment: "OVERRULED",
      }),
    ])
    expect(body).toContain("Whether bail is grantable under section 497?")
    expect(body).toContain("2099 SCMR 4401")
    expect(body).toContain("[OVERRULED]")
    expect(body).toContain("Bail under section 497 CrPC.")
    expect(body).toContain("This report does not invent one.")
    expect(body).toContain("Not a filing")
    expect(body).toContain("Download only")
    expect(body).toContain("not transmitted to any court")
    expect(body).not.toMatch(/PLD 2020 SC 1/)
    const missingExtract = renderCompendiumBody("Research Compendium", note, [
      auth({ order: 1, citation: "2099 SCMR 4401", locator: "2099 SCMR 4401", extract: null }),
    ])
    expect(missingExtract).toContain(REQUIRES_VERIFICATION)
  })
})
