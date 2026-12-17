/**
 * Module 18 research routes with synthetic corpus and in-memory search.
 */
import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { resetResearchOpsForTests, setResearchSourceForTests } from "../src/d5/researchOps"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"
import { memoryResearchSource } from "@/services/d5-1/researchCorpus"
import { SpineStore } from "@/platform/spine/store"
import { seedJudgment } from "@/services/d4-2/draftingIntelligence"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"

function hit(id: string, citation: string, classification: CitationHit["classification"]): CitationHit {
  return {
    id,
    citation,
    caseTitle: "Synthetic bail",
    court: "Supreme Court",
    year: 2099,
    reporter: "SCMR",
    benchType: "division",
    isLandmark: false,
    isOverruled: false,
    classification,
  }
}

function detail(row: CitationHit): CitationDetail {
  return {
    ...row,
    decisionDate: "2099-06-01",
    headnotes: "Bail under section 497 CrPC.",
    fullText: "Synthetic judgment text.",
    summary: "Bail may be granted when further inquiry is needed.",
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment: row.isOverruled ? "OVERRULED" : "OK",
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

const rows = [detail(hit(PUBLIC_ID, "2099 SCMR 4401", "public")), detail(hit(SECRET_ID, "2099 SCMR 4402", "privileged"))]

const citationCorpus: CitationCorpus = {
  source: "public_corpus",
  async search(): Promise<CitationPage> {
    return { source: "public_corpus", items: rows, nextCursor: null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
  },
  async landmarks(): Promise<LandmarkPage> {
    return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  },
}

function bailStore(): SpineStore {
  const store = new SpineStore()
  seedJudgment(store, PUBLIC_ID, "Bail under section 497 CrPC synthetic", "division", "2099 SCMR 4401")
  seedJudgment(store, SECRET_ID, "Privileged bail synthetic", "division", "2099 SCMR 4402")
  return store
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
        "x-forwarded-for": `10.22.0.${Math.floor(Math.random() * 200) + 1}`,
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

describe.skipIf(!EMULATORS)("Module 18 research workspace", () => {
  afterEach(() => {
    resetCitationCorpusForTests()
    resetResearchOpsForTests()
  })

  it("search returns ranked bail hits with treatment and hides privileged rows from associates", async () => {
    setCitationCorpusForTests(citationCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const partnerOut = await call(partner.token, firmId, "GET", "/api/d5/research/search", { q: "bail 497", k: "5" })
    expect(partnerOut.status).toBe(200)
    const partnerItems = (partnerOut.body as { items?: Array<{ corpusId: string; treatmentAlert: boolean }> }).items ?? []
    expect(partnerItems.some((row) => row.corpusId === PUBLIC_ID)).toBe(true)
    expect(partnerItems.some((row) => row.corpusId === SECRET_ID)).toBe(true)
    const associateOut = await call(associate.token, firmId, "GET", "/api/d5/research/search", { q: "bail 497", k: "5" })
    expect(associateOut.status).toBe(200)
    const associateItems = (associateOut.body as { items?: Array<{ corpusId: string }> }).items ?? []
    expect(associateItems.some((row) => row.corpusId === PUBLIC_ID)).toBe(true)
    expect(associateItems.some((row) => row.corpusId === SECRET_ID)).toBe(false)
  })

  it("clarifyProposition returns a reading and createResearchNote stores a note", async () => {
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const clarified = await call(partner.token, firmId, "POST", "/api/d5/research/clarifyProposition", {
      text: "Whether bail is grantable under section 497",
      mode: "cases",
    })
    expect(clarified.status).toBe(200)
    expect((clarified.body as { reading?: string }).reading).toContain("Whether bail")
    const key = randomUUID()
    const first = mockRes()
    await createRouter(ROUTES)(
      {
        method: "POST",
        path: "/api/d5/research/createResearchNote",
        headers: {
          authorization: `Bearer ${partner.token}`,
          "x-firm-id": firmId,
          "content-type": "application/json",
          "idempotency-key": key,
          "x-forwarded-for": "10.22.0.5",
        },
        body: { proposition: (clarified.body as { proposition: string }).proposition },
        rawBody: Buffer.from(JSON.stringify({ proposition: (clarified.body as { proposition: string }).proposition })),
        ip: "127.0.0.1",
      } as never,
      first.res as never
    )
    expect(first.out.status).toBe(200)
    const noteId = (first.out.body as { noteId?: string }).noteId
    expect(noteId).toBeTruthy()
    const second = mockRes()
    await createRouter(ROUTES)(
      {
        method: "POST",
        path: "/api/d5/research/createResearchNote",
        headers: {
          authorization: `Bearer ${partner.token}`,
          "x-firm-id": firmId,
          "content-type": "application/json",
          "idempotency-key": key,
          "x-forwarded-for": "10.22.0.6",
        },
        body: { proposition: (clarified.body as { proposition: string }).proposition },
        rawBody: Buffer.from(JSON.stringify({ proposition: (clarified.body as { proposition: string }).proposition })),
        ip: "127.0.0.1",
      } as never,
      second.res as never
    )
    expect((second.out.body as { noteId?: string }).noteId).toBe(noteId)
    const listed = await call(partner.token, firmId, "GET", "/api/d5/research/listResearchNotes", { limit: "10" })
    expect(listed.status).toBe(200)
    expect((listed.body as { items?: unknown[] }).items?.length).toBeGreaterThan(0)
  })
})