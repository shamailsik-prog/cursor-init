/**
 * Opening a citation is an equality lookup. A search page of partial matches
 * must not decide that the citation is missing.
 */
import { describe, expect, it } from "vitest"
import { PublicCitationCorpus } from "../src/d5/citationCorpus"
import type { CitationDetail, CitationHit } from "@/platform/library/citationView"
import { HttpError } from "../src/http/errors"
import { PublicCorpusRejected } from "../src/d5/publicCorpusHttp"

const EXACT = "2099 SCMR 5"
const EXACT_ID = "33333333-3333-4333-8333-333333333333"

function hit(citation: string, id: string): CitationHit {
  return {
    id,
    citation,
    caseTitle: "Synthetic",
    court: null,
    year: 2099,
    reporter: "SCMR",
    benchType: null,
    isLandmark: false,
    isOverruled: false,
    classification: "public",
  }
}

function detail(row: CitationHit, caution: CitationDetail["textCaution"]): CitationDetail {
  return {
    ...row,
    decisionDate: null,
    headnotes: "Synthetic headnote.",
    fullText: "Synthetic text.",
    summary: null,
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment: caution === "none" ? "OK" : "UNVERIFIED",
    overruledBy: null,
    source: "public_corpus",
    textAvailable: true,
    citingAvailable: true,
    statutesAvailable: true,
    textCaution: caution,
    confidence: caution === "low_confidence" ? 0.1 : 0.9,
    sourceTrust: caution === "review" ? "review" : "trusted",
  }
}

describe("exact citation lookup", () => {
  it("finds a citation that sits after more than 60 partial search hits", async () => {
    const decoys = Array.from({ length: 80 }, (_, index) => hit(`2099 SCMR ${1000 + index}`, `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`))
    expect(decoys.slice(0, 60).some((row) => row.citation === EXACT)).toBe(false)
    let searches = 0
    const corpus = new PublicCitationCorpus({
      async search() {
        searches += 1
        const start = (searches - 1) * 20
        const items = decoys.slice(start, start + 20)
        return { items, nextCursor: start + 20 < decoys.length ? `p${searches}` : null }
      },
      async landmarks() {
        return { items: [], nextCursor: null }
      },
      async detail(id) {
        return id === EXACT_ID ? detail(hit(EXACT, EXACT_ID), "none") : null
      },
      async openCitation(citation) {
        return citation === EXACT ? detail(hit(EXACT, EXACT_ID), "none") : null
      },
    })
    const found = await corpus.get({ citation: EXACT })
    expect(found?.id).toBe(EXACT_ID)
    expect(found?.citation).toBe(EXACT)
    expect(searches).toBe(0)
    expect(await corpus.get({ id: EXACT_ID })).toMatchObject({ citation: EXACT })
  })

  it("skips reporter pages that do not match and reports no further rows when the corpus ends", async () => {
    const pages: CitationHit[][] = [
      [hit("2099 PLD SC 1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1")],
      [hit("2099 YLR 2", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2")],
      [hit("2099 SCMR 9", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3")],
    ]
    let searches = 0
    const corpus = new PublicCitationCorpus({
      async search(_q, _limit, cursor) {
        const index = cursor === null ? 0 : Number(cursor)
        searches += 1
        const items = pages[index] ?? []
        const next = index + 1 < pages.length ? String(index + 1) : null
        return { items, nextCursor: next }
      },
      async landmarks() {
        return {
          items: [hit("2099 PLD SC 1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"), hit("2099 SCMR 9", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3")],
          nextCursor: null,
        }
      },
      async detail() {
        return null
      },
      async openCitation() {
        return null
      },
    })
    const page = await corpus.search({ q: "2099", reporter: "SCMR", limit: 20, cursor: null })
    expect(page.items.map((row) => row.citation)).toEqual(["2099 SCMR 9"])
    expect(page.nextCursor).toBeNull()
    expect(searches).toBe(3)
    const landmarks = await corpus.landmarks({ q: "2099", reporter: "SCMR", limit: 20, cursor: null })
    expect(landmarks.items.map((row) => row.citation)).toEqual(["2099 SCMR 9"])
    expect(landmarks.landmarkFlag).toBe("available")
  })

  it("maps a refused cursor to 400 and a long citation to 400", async () => {
    const corpus = new PublicCitationCorpus({
      async search() {
        throw new PublicCorpusRejected(400)
      },
      async landmarks() {
        throw new PublicCorpusRejected(422)
      },
      async detail() {
        return null
      },
      async openCitation() {
        throw new PublicCorpusRejected(422)
      },
    })
    await expect(corpus.search({ q: "2099 SCMR", reporter: null, limit: 20, cursor: "cursorok" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_cursor",
    })
    await expect(corpus.landmarks({ q: null, reporter: null, limit: 20, cursor: "cursorok" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_query",
    })
    await expect(corpus.get({ citation: "2099 SCMR 5" })).rejects.toBeInstanceOf(HttpError)
    await expect(corpus.get({ citation: "2099 SCMR 5" })).rejects.toMatchObject({ status: 400, code: "invalid_citation" })
    await expect(corpus.get({ citation: `2099 SCMR ${"9".repeat(191)}` })).rejects.toMatchObject({ status: 400, code: "invalid_citation" })
  })
})
