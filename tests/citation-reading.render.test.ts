/**
 * The reading label is part of the citation screen. A low-confidence or review
 * row shows the warning and does not say Treatment OK.
 */
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CitationLinks, CitationReading } from "@/app/practice/library/citations/reading"
import type { CitationDetail } from "@/platform/library/citationView"

function row(caution: CitationDetail["textCaution"], treatment: CitationDetail["treatment"]): CitationDetail {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    citation: "2099 SCMR 1001",
    caseTitle: "Synthetic",
    court: null,
    year: 2099,
    reporter: "SCMR",
    benchType: null,
    isLandmark: false,
    isOverruled: false,
    classification: "public",
    decisionDate: null,
    headnotes: "Synthetic headnote.",
    fullText: "garbled",
    summary: null,
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment,
    overruledBy: null,
    source: "public_corpus",
    textAvailable: true,
    citingAvailable: true,
    statutesAvailable: true,
    linksAvailable: true,
    citingTruncated: false,
    textCaution: caution,
    confidence: caution === "low_confidence" ? 0.1 : 0.9,
    sourceTrust: caution === "review" ? "review" : "trusted",
  }
}

describe("citation reading label", () => {
  it("labels low-confidence OCR and does not say Treatment OK", () => {
    const html = renderToStaticMarkup(createElement(CitationReading, { detail: row("low_confidence", "UNVERIFIED") }))
    expect(html).toContain("Low-confidence OCR, verify against source")
    expect(html).toContain("Treatment UNVERIFIED")
    expect(html).not.toContain("Treatment OK")
  })

  it("labels a review-trust row and does not say Treatment OK", () => {
    const html = renderToStaticMarkup(createElement(CitationReading, { detail: row("review", "UNVERIFIED") }))
    expect(html).toContain("Review-trust source, verify against source")
    expect(html).not.toContain("Treatment OK")
  })

  it("shows Treatment OK only when the reading has no caution", () => {
    const html = renderToStaticMarkup(createElement(CitationReading, { detail: row("none", "OK") }))
    expect(html).toContain("Treatment OK")
    expect(html).not.toContain("verify against source")
  })

  it("shows an error when links are unavailable and names a truncated citing list", () => {
    const down = row("none", "UNVERIFIED")
    down.linksAvailable = false
    const missing = renderToStaticMarkup(createElement(CitationLinks, { detail: down }))
    expect(missing).toContain("Cited authorities could not be loaded.")
    expect(missing).toContain("Citing authorities could not be loaded.")
    expect(missing).toContain("Related statutes could not be loaded.")
    expect(missing).not.toContain("None on this row.")
    const empty = row("none", "UNVERIFIED")
    const none = renderToStaticMarkup(createElement(CitationLinks, { detail: empty }))
    expect(none).toContain("None on this row.")
    expect(none).toContain("No published citing authority on this row.")
    const cut = row("none", "UNVERIFIED")
    cut.citingTruncated = true
    cut.citing = [{ ...cut, id: "22222222-2222-4222-8222-222222222222", citation: "2099 SCMR 2" }]
    const truncated = renderToStaticMarkup(createElement(CitationLinks, { detail: cut }))
    expect(truncated).toContain("Further citing authorities were not included.")
  })
})
