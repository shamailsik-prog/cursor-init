/**
 * Module 21 over the HTTP router with a synthetic corpus. The seam is test-only.
 * A privileged row is absent from search and 404 on open for a caller who is not cleared.
 */
import { randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup, CitationSearch } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"

function hit(id: string, citation: string, classification: CitationHit["classification"]): CitationHit {
  return {
    id,
    citation,
    caseTitle: "Synthetic",
    court: null,
    year: 2099,
    reporter: citation.includes("PLD") ? "PLD" : "SCMR",
    benchType: "division",
    isLandmark: false,
    isOverruled: false,
    classification,
  }
}

function detail(row: CitationHit, headnotes: string): CitationDetail {
  return {
    ...row,
    decisionDate: null,
    headnotes,
    fullText: "Synthetic text.",
    summary: null,
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: ["2099 PLD SC 9"],
    citing: [],
    statutes: [{ label: "Synthetic statute s.1" }],
    aliases: [],
    treatment: "OK",
    overruledBy: null,
    source: "public_corpus",
    textAvailable: true,
    citingAvailable: true,
    statutesAvailable: true,
    linksAvailable: true,
    citingTruncated: false,
    textCaution: "none",
    confidence: 0.9,
    sourceTrust: "trusted",
  }
}

const rows = [
  detail(hit(PUBLIC_ID, "2099 SCMR 1001", "public"), "Synthetic public headnote."),
  detail(hit(SECRET_ID, "2099 SCMR 1002", "privileged"), "Synthetic privileged headnote."),
]

const corpus: CitationCorpus = {
  source: "public_corpus",
  async search(input: CitationSearch): Promise<CitationPage> {
    if (input.cursor === "more") return { source: "public_corpus", items: [], nextCursor: null }
    const items = rows.filter((row) => row.citation.includes(input.q) || (row.caseTitle ?? "").includes(input.q))
    return { source: "public_corpus", items, nextCursor: items.length > 0 ? "more" : null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
  },
  async landmarks(input: { cursor: string | null; reporter: CitationHit["reporter"] | null }): Promise<LandmarkPage> {
    if (input.cursor === "more") {
      return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "available" }
    }
    return {
      source: "public_corpus",
      items: rows.filter((row) => row.classification === "public"),
      nextCursor: "more",
      landmarkFlag: "available",
    }
  },
}

async function call(token: string, firmId: string, method: "GET" | "POST", path: string, data: Record<string, unknown>) {
  const { res, out } = mockRes()
  await createRouter(ROUTES)(
    {
      method,
      path,
      headers: {
        authorization: `Bearer ${token}`,
        "x-firm-id": firmId,
        "content-type": "application/json",
        "idempotency-key": method === "POST" ? randomUUID() : "",
        "x-forwarded-for": `10.21.0.${Math.floor(Math.random() * 200) + 1}`,
      },
      body: method === "POST" ? data : undefined,
      query: method === "GET" ? data : undefined,
      rawBody: Buffer.from(method === "POST" ? JSON.stringify(data) : ""),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}

describe.skipIf(!EMULATORS)("citation viewer", () => {
  afterEach(async () => {
    await resetCitationCorpusForTests()
  })

  it("omits a privileged citation from a confidential associate and shows it to a cleared partner", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm")
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })

    const hidden = await call(associate.token, firmId, "GET", "/api/d5/library/searchCitations", { q: "2099 SCMR" })
    expect(hidden.status).toBe(200)
    const hiddenBody = hidden.body as { items: { citation: string }[]; nextCursor: string | null }
    const hiddenItems = hiddenBody.items.map((row) => row.citation)
    expect(hiddenItems).toEqual(["2099 SCMR 1001"])
    expect(typeof hiddenBody.nextCursor).toBe("string")
    const reused = await call(associate.token, firmId, "GET", "/api/d5/library/searchCitations", {
      q: "2099 SCMR 1001",
      cursor: hiddenBody.nextCursor ?? "",
    })
    expect(reused.status).toBe(200)
    expect((reused.body as { items: { citation: string }[] }).items.map((row) => row.citation)).toEqual(["2099 SCMR 1001"])
    const nextPage = await call(associate.token, firmId, "GET", "/api/d5/library/searchCitations", {
      q: "2099 SCMR",
      cursor: hiddenBody.nextCursor ?? "",
    })
    expect(nextPage.status).toBe(200)
    expect(nextPage.body).toEqual({ source: "public_corpus", items: [], nextCursor: null })
    const tampered = await call(associate.token, firmId, "GET", "/api/d5/library/searchCitations", {
      q: "2099 SCMR",
      cursor: "more",
    })
    expect(tampered.status).toBe(400)
    expect(tampered.body).toEqual({ error: { code: "invalid_cursor" } })

    const landmarks = await call(associate.token, firmId, "GET", "/api/d5/library/getLandmarks", { q: "2099" })
    expect(landmarks.status).toBe(200)
    const landmarkCursor = (landmarks.body as { nextCursor: string | null }).nextCursor
    expect(typeof landmarkCursor).toBe("string")
    const landmarkPage = await call(associate.token, firmId, "GET", "/api/d5/library/getLandmarks", {
      q: "2099",
      cursor: landmarkCursor ?? "",
    })
    expect(landmarkPage.status).toBe(200)
    expect((landmarkPage.body as { items: unknown[]; nextCursor: string | null }).items).toEqual([])
    expect((landmarkPage.body as { nextCursor: string | null }).nextCursor).toBe(null)

    const missed = await call(associate.token, firmId, "GET", "/api/d5/library/getCitation", { id: SECRET_ID })
    expect(missed.status).toBe(404)
    expect(missed.body).toEqual({ error: { code: "citation_not_found" } })

    const opened = await call(partner.token, firmId, "GET", "/api/d5/library/getCitation", { id: SECRET_ID })
    expect(opened.status).toBe(200)
    expect(opened.body).toMatchObject({ citation: "2099 SCMR 1002", headnotes: "Synthetic privileged headnote.", fullText: "Synthetic text." })

    const pinned = await call(partner.token, firmId, "POST", "/api/d5/library/pinCitation", { id: SECRET_ID })
    expect(pinned.status).toBe(200)
    const listed = await call(associate.token, firmId, "GET", "/api/d5/library/listCitationPins", {})
    expect(listed.status).toBe(200)
    expect((listed.body as { items: unknown[] }).items).toEqual([])
    const partnerList = await call(partner.token, firmId, "GET", "/api/d5/library/listCitationPins", {})
    expect((partnerList.body as { items: { citation: string }[] }).items.map((row) => row.citation)).toEqual(["2099 SCMR 1002"])
  })

  it("does not present a low-confidence or review row as Treatment OK", async () => {
    const low = detail(hit(PUBLIC_ID, "2099 SCMR 1001", "public"), "garbled ocr")
    low.treatment = "OK"
    low.textCaution = "low_confidence"
    low.confidence = 0.1
    low.sourceTrust = "trusted"
    low.fullText = "garbled"
    const review = detail(hit(SECRET_ID, "2099 SCMR 1002", "public"), "review text")
    review.treatment = "OK"
    review.textCaution = "review"
    review.confidence = 0.9
    review.sourceTrust = "review"
    const flagged: CitationCorpus = {
      source: "public_corpus",
      async search() {
        return { source: "public_corpus", items: [], nextCursor: null }
      },
      async get(input) {
        if (input.id === PUBLIC_ID) return low
        if (input.id === SECRET_ID) return review
        return null
      },
      async landmarks() {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "available" }
      },
    }
    setCitationCorpusForTests(flagged)
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "public" })
    const opened = await call(partner.token, firmId, "GET", "/api/d5/library/getCitation", { id: PUBLIC_ID })
    expect(opened.status).toBe(200)
    expect(opened.body).toMatchObject({
      treatment: "UNVERIFIED",
      textCaution: "low_confidence",
      confidence: 0.1,
      sourceTrust: "trusted",
      fullText: "garbled",
    })
    const treated = await call(partner.token, firmId, "GET", "/api/d5/library/getTreatment", { id: SECRET_ID })
    expect(treated.status).toBe(200)
    expect(treated.body).toMatchObject({ treatment: "UNVERIFIED", textCaution: "review", sourceTrust: "review", confidence: 0.9 })
  })

  it("applies the matter filter before the 100-pin cap", async () => {
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "public" })
    const matterId = uniq("matter")
    const batch = adminDb().batch()
    for (let index = 0; index < 100; index += 1) {
      batch.set(adminDb().collection("citation_pins").doc(`pin_a${String(index).padStart(3, "0")}`), {
        firmId,
        matterId,
        citation: `2099 SCMR ${2000 + index}`,
        judgmentId: PUBLIC_ID,
        caseTitle: "Synthetic",
        reporter: "SCMR",
        classification: "public",
        createdBy: "test",
        createdAt: Timestamp.fromMillis(1_700_000_000_000 + index),
      })
    }
    batch.set(adminDb().collection("citation_pins").doc("pin_z_firm"), {
      firmId,
      matterId: null,
      citation: "2099 SCMR 5",
      judgmentId: PUBLIC_ID,
      caseTitle: "Synthetic",
      reporter: "SCMR",
      classification: "public",
      createdBy: "test",
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
    })
    await batch.commit()
    const listed = await call(partner.token, firmId, "GET", "/api/d5/library/listCitationPins", {})
    expect(listed.status).toBe(200)
    expect((listed.body as { items: { citation: string }[] }).items.map((row) => row.citation)).toEqual(["2099 SCMR 5"])
  })

  it("refuses a citation longer than 200 characters with 400", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "public" })
    const out = await call(partner.token, firmId, "GET", "/api/d5/library/getCitation", { citation: `2099 SCMR ${"9".repeat(250)}` })
    expect(out.status).toBe(400)
    expect(out.body).toEqual({ error: { code: "invalid_citation" } })
  })

  it("answers 503 when no corpus is configured", async () => {
    const saved = {
      SIKANDER_CORPUS_PUBLIC_BASE_URL: process.env.SIKANDER_CORPUS_PUBLIC_BASE_URL,
      SIKANDER_CORPUS_READER_URL: process.env.SIKANDER_CORPUS_READER_URL,
      SIKANDER_CORPUS_READER_CA: process.env.SIKANDER_CORPUS_READER_CA,
      SIKANDER_CORPUS_MAX_STALENESS_HOURS: process.env.SIKANDER_CORPUS_MAX_STALENESS_HOURS,
    }
    delete process.env.SIKANDER_CORPUS_PUBLIC_BASE_URL
    delete process.env.SIKANDER_CORPUS_READER_URL
    delete process.env.SIKANDER_CORPUS_READER_CA
    delete process.env.SIKANDER_CORPUS_MAX_STALENESS_HOURS
    await resetCitationCorpusForTests()
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "public" })
    try {
      const out = await call(partner.token, firmId, "GET", "/api/d5/library/searchCitations", { q: "2099 SCMR" })
      expect(out.status).toBe(503)
      expect(out.body).toEqual({ error: { code: "corpus_unavailable" } })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await resetCitationCorpusForTests()
    }
  })
})
