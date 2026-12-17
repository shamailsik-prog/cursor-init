import { describe, expect, it } from "vitest"
import {
  citationLabel,
  citationMatchesReporter,
  likeContains,
  mapPublicDetail,
  mapPublicSummary,
  parseReporter,
  parseSearchText,
  presentTreatment,
  projectHits,
  recordedTreatment,
  visibleTo,
  type CitationHit,
} from "@/platform/library/citationView"

const hit = (classification: CitationHit["classification"], citation = "2099 SCMR 1001"): CitationHit => ({
  id: "11111111-1111-4111-8111-111111111111",
  citation,
  caseTitle: "Synthetic",
  court: null,
  year: 2099,
  reporter: "SCMR",
  benchType: "division",
  isLandmark: false,
  isOverruled: false,
  classification,
})

describe("citation viewer clearance", () => {
  it("hides privileged and restricted rows from a caller who is not cleared", () => {
    const rows = [hit("public"), hit("privileged", "2099 SCMR 1002"), hit("privileged-restricted", "2099 SCMR 1003")]
    expect(projectHits("confidential", rows).map((row) => row.citation)).toEqual(["2099 SCMR 1001"])
    expect(projectHits("privileged", rows).map((row) => row.classification)).toEqual(["public", "privileged"])
    expect(visibleTo("privileged-restricted", "privileged-restricted")).toBe(true)
    expect(visibleTo("public", "internal")).toBe(false)
  })

  it("hides an unknown label and stamps an omitted published label as public", () => {
    expect(citationLabel("secret", "public")).toBeNull()
    expect(citationLabel(undefined, "public")).toBe("public")
    expect(citationLabel(undefined, "hide")).toBeNull()
    expect(visibleTo("privileged-restricted", citationLabel("not-a-label", "hide"))).toBe(false)
  })

  it("accepts a bounded literal and the four reporters", () => {
    expect(parseSearchText("  2099 SCMR  ")).toBe("2099 SCMR")
    expect(parseSearchText("a")).toBeNull()
    expect(parseSearchText("%_")).toBeNull()
    expect(parseSearchText("bad\u0000text")).toBeNull()
    expect(parseReporter("SCMR")).toEqual({ ok: true, reporter: "SCMR" })
    expect(parseReporter("")).toEqual({ ok: true, reporter: null })
    expect(parseReporter("PCrLJ")).toEqual({ ok: false })
    expect(citationMatchesReporter("PLD 2099 SC 1", "PLD")).toBe(true)
    expect(citationMatchesReporter("2099 SCMR 1001", "SCMR")).toBe(true)
    expect(citationMatchesReporter("2099 SCMR 1001", "PLD")).toBe(false)
    expect(likeContains("100%")).toBe("%100\\%%")
  })

  it("maps a published case and hides a row whose classification key is unknown", () => {
    const detail = mapPublicDetail(
      {
        id: "11111111-1111-4111-8111-111111111111",
        citation: "2099 SCMR 1001",
        case_title: "Synthetic",
        court: "Supreme Court",
        year: 2099,
        reporter: "SCMR",
        is_overruled: false,
        is_landmark: true,
        headnotes: "Synthetic headnote.",
        full_text: "Synthetic text.",
      },
      { cases_cited: ["2099 PLD SC 1"], statutes_cited: ["Synthetic statute s.1"], citing: [] }
    )
    expect(detail?.classification).toBe("public")
    expect(detail?.headnotes).toBe("Synthetic headnote.")
    expect(detail?.fullText).toBe("Synthetic text.")
    expect(detail?.casesCited).toEqual(["2099 PLD SC 1"])
    expect(detail?.statutes).toEqual([{ label: "Synthetic statute s.1" }])
    expect(detail?.textAvailable).toBe(true)
    expect(detail?.textCaution).toBe("low_confidence")
    expect(detail?.treatment).toBe("UNVERIFIED")
    const trusted = mapPublicDetail(
      {
        id: "11111111-1111-4111-8111-111111111111",
        citation: "2099 SCMR 1001",
        is_overruled: false,
        is_landmark: false,
        full_text: "Synthetic text.",
      },
      { cases_cited: [], statutes_cited: [], citing: [] },
      { confidence_score: 0.9, source_trust: "trusted", text_caution: "none" }
    )
    expect(trusted?.treatment).toBe("UNVERIFIED")
    expect(trusted?.textCaution).toBe("none")
    expect(trusted?.linksAvailable).toBe(true)
    const low = mapPublicDetail(
      {
        id: "11111111-1111-4111-8111-111111111111",
        citation: "2099 SCMR 1001",
        is_overruled: false,
        full_text: "garbled",
      },
      null,
      { confidence_score: 0.1, source_trust: "trusted", text_caution: "none" }
    )
    expect(low?.textCaution).toBe("low_confidence")
    expect(low?.treatment).toBe("UNVERIFIED")
    expect(mapPublicSummary({ id: "11111111-1111-4111-8111-111111111111", citation: "2099 SCMR 1001", classification: "nope" })).toBeNull()
  })

  it("M4 M4b M5: OK is a recorded verdict, and 0.5 is the confidence floor", () => {
    const base = {
      id: "11111111-1111-4111-8111-111111111111",
      citation: "2099 SCMR 1001",
      full_text: "Synthetic text.",
    }
    const links = { cases_cited: [], statutes_cited: [], citing: [] }
    const trusted = { confidence_score: 0.9, source_trust: "trusted", text_caution: "none" }
    const overruled = mapPublicDetail({ ...base, is_overruled: true }, links, trusted)
    expect(overruled?.treatment).toBe("OVERRULED")
    const byAnother = mapPublicDetail({ ...base, is_overruled: false, overruled_by: "2099 SCMR 1" }, links, trusted)
    expect(byAnother?.treatment).toBe("OVERRULED")
    expect(recordedTreatment({ verdict: "VERIFIED", pending: false, isOverruled: null, overruledBy: null })).toBe("OK")
    expect(recordedTreatment({ verdict: "VERIFIED", pending: true, isOverruled: null, overruledBy: null })).toBe("PENDING")
    expect(presentTreatment("OK", "none")).toBe("OK")
    expect(presentTreatment("OK", "low_confidence")).toBe("UNVERIFIED")
    expect(presentTreatment("OK", "review")).toBe("UNVERIFIED")
    const atFloor = mapPublicDetail({ ...base, is_overruled: false }, links, { confidence_score: 0.5, source_trust: "trusted", text_caution: "none" })
    expect(atFloor?.textCaution).toBe("none")
    expect(atFloor?.treatment).toBe("UNVERIFIED")
    const below = mapPublicDetail({ ...base, is_overruled: false }, links, { confidence_score: 0.49, source_trust: "trusted", text_caution: "none" })
    expect(below?.textCaution).toBe("low_confidence")
    expect(below?.treatment).toBe("UNVERIFIED")
    const missing = mapPublicDetail({ ...base, is_overruled: false }, links, null)
    expect(missing?.textCaution).toBe("low_confidence")
    expect(missing?.treatment).toBe("UNVERIFIED")
  })

  it("N8 N10 N11: unknown trust, a review source, and an unnamed trust are not a clean reading", () => {
    const base = {
      id: "11111111-1111-4111-8111-111111111111",
      citation: "2099 SCMR 1001",
      full_text: "Synthetic text.",
      is_overruled: false,
    }
    const links = { cases_cited: [], statutes_cited: [], citing: [] }
    const unknown = mapPublicDetail(base, links, { confidence_score: 0.9, source_trust: "unknown", text_caution: "none" })
    expect(unknown?.textCaution).toBe("low_confidence")
    expect(unknown?.treatment).toBe("UNVERIFIED")
    const review = mapPublicDetail(base, links, { confidence_score: 0.9, source_trust: "review", text_caution: "none" })
    expect(review?.textCaution).toBe("review")
    expect(review?.treatment).toBe("UNVERIFIED")
    const unnamed = mapPublicDetail(base, links, { confidence_score: 0.9, source_trust: "not-a-trust", text_caution: "none" })
    expect(unnamed?.textCaution).toBe("low_confidence")
    expect(unnamed?.sourceTrust).toBeNull()
  })

  it("a links 404 is an error and citing_truncated is kept", () => {
    const row = {
      id: "11111111-1111-4111-8111-111111111111",
      citation: "2099 SCMR 1001",
      is_overruled: false,
      full_text: "Synthetic text.",
    }
    const assurance = { confidence_score: 0.9, source_trust: "trusted", text_caution: "none" }
    const down = mapPublicDetail(row, { unavailable: true }, assurance)
    expect(down?.linksAvailable).toBe(false)
    expect(down?.casesCited).toEqual([])
    expect(down?.citingTruncated).toBe(false)
    const cut = mapPublicDetail(row, { cases_cited: [], statutes_cited: [], citing: [], citing_truncated: true }, assurance)
    expect(cut?.linksAvailable).toBe(true)
    expect(cut?.citingTruncated).toBe(true)
  })
})
