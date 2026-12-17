/**
 * Opening a citation is an equality lookup. A search page of partial matches
 * must not decide that the citation is missing.
 */
import { describe, expect, it } from "vitest"
import { PublicCitationCorpus } from "../src/d5/citationCorpus"
import type { CitationDetail, CitationHit } from "@/platform/library/citationView"
import { HttpError } from "../src/http/errors"
import { PublicCorpusClient, PublicCorpusRejected } from "../src/d5/publicCorpusHttp"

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
    linksAvailable: true,
    citingTruncated: false,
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

  it("M2 M3: a reporter page is one corpus call and is not empty when a later row matches", async () => {
    let searches = 0
    let landmarks = 0
    const corpus = new PublicCitationCorpus({
      async search(_q, limit, cursor, reporter) {
        searches += 1
        expect(limit).toBe(1)
        if (reporter !== "PLD") {
          const index = cursor === null ? 0 : Number(cursor)
          if (index < 60) return { items: [hit(`2099 SCMR ${1000 + index}`, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2")], nextCursor: String(index + 1) }
        }
        return {
          items: [hit("PLD 2099 SC 1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1")],
          nextCursor: "morepld",
        }
      },
      async landmarks(_q, _limit, _cursor, reporter) {
        landmarks += 1
        expect(reporter).toBe("SCMR")
        return { items: [hit("2099 SCMR 9", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3")], nextCursor: null }
      },
      async detail() {
        return null
      },
      async openCitation() {
        return null
      },
    })
    const page = await corpus.search({ q: "2099", reporter: "PLD", limit: 1, cursor: null })
    expect(page.items.map((row) => row.citation)).toEqual(["PLD 2099 SC 1"])
    expect(page.nextCursor).toBe("morepld")
    expect(searches).toBe(1)
    const marks = await corpus.landmarks({ q: "2099", reporter: "SCMR", limit: 1, cursor: null })
    expect(marks.items.map((row) => row.citation)).toEqual(["2099 SCMR 9"])
    expect(marks.landmarkFlag).toBe("available")
    expect(landmarks).toBe(1)
  })

  it("M14: two stored rows for one citation are 409, not the first row", async () => {
    const corpus = new PublicCitationCorpus({
      async search() {
        return { items: [], nextCursor: null }
      },
      async landmarks() {
        return { items: [], nextCursor: null }
      },
      async detail() {
        return null
      },
      async openCitation() {
        throw new PublicCorpusRejected(409)
      },
    })
    await expect(corpus.get({ citation: "2099 SCMR 5" })).rejects.toMatchObject({ status: 409, code: "citation_ambiguous" })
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

  it("M2: the public client puts the reporter on the search and landmark URLs", async () => {
    const seen: string[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      seen.push(url)
      return new Response(JSON.stringify({ items: [], next_cursor: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    try {
      const client = new PublicCorpusClient("http://127.0.0.1:9")
      await client.search("2099", 1, null, "PLD")
      await client.landmarks("2099", 1, null, "SCMR")
      await client.search("2099", 1, null, null)
    } finally {
      globalThis.fetch = original
    }
    expect(seen[0]).toContain("reporter=PLD")
    expect(seen[1]).toContain("reporter=SCMR")
    expect(seen[2]).not.toContain("reporter=")
  })
})
