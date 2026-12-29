/**
 * Module 18 research routes with synthetic corpus and in-memory search.
 */
import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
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

async function call(
  token: string,
  firmId: string,
  method: "GET" | "POST",
  path: string,
  data: Record<string, unknown>,
  idempotencyKey = ""
) {
  const { res, out } = mockRes()
  await createRouter(ROUTES)(
    {
      method,
      path,
      headers: {
        authorization: `Bearer ${token}`,
        "x-firm-id": firmId,
        "content-type": "application/json",
        "idempotency-key": method === "POST" ? idempotencyKey || randomUUID() : "",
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

async function seedMatter(firmId: string, partnerUid: string, associateUid: string, matterId: string) {
  await adminDb().collection("firms").doc(firmId).set({ name: "Research firm", dataResidency: "PK", plan: "internal" })
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, title: "Bail matter", classification: "confidential", matterNo: "M-1" })
  for (const [uid, role] of [
    [partnerUid, "partner"],
    [associateUid, "associate"],
  ] as const) {
    await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
      firmId,
      matterId,
      userId: uid,
      role,
      classification: "confidential",
    })
  }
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

  it("clarifyProposition returns a reading and createResearchNote is idempotent per key", async () => {
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const clarified = await call(partner.token, firmId, "POST", "/api/d5/research/clarifyProposition", {
      text: "Whether bail is grantable under section 497",
      mode: "cases",
    })
    expect(clarified.status).toBe(200)
    expect((clarified.body as { reading?: string }).reading).toContain("Whether bail")
    const key = randomUUID()
    const first = await call(
      partner.token,
      firmId,
      "POST",
      "/api/d5/research/createResearchNote",
      { proposition: (clarified.body as { proposition: string }).proposition },
      key
    )
    expect(first.status).toBe(200)
    const noteIdResolved = (first.body as { noteId?: string }).noteId
    expect(noteIdResolved).toBeTruthy()
    const second = await call(
      partner.token,
      firmId,
      "POST",
      "/api/d5/research/createResearchNote",
      { proposition: (clarified.body as { proposition: string }).proposition },
      key
    )
    expect(second.status).toBe(200)
    expect((second.body as { noteId?: string; reused?: boolean }).noteId).toBe(noteIdResolved)
    expect((second.body as { reused?: boolean }).reused).toBe(true)
    const listed = await call(partner.token, firmId, "GET", "/api/d5/research/listResearchNotes", { limit: "10" })
    expect(listed.status).toBe(200)
    expect((listed.body as { items?: unknown[] }).items?.length).toBeGreaterThan(0)
  })

  it("saveResearchSession is idempotent (three same keys → one session doc)", async () => {
    setCitationCorpusForTests(citationCorpus)
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const key = randomUUID()
  const body = { query: "bail 497", mode: "cases", items: [{ corpusId: PUBLIC_ID, citation: "FAKE", verified: true }] }
    const a = await call(partner.token, firmId, "POST", "/api/d5/research/saveResearchSession", body, key)
    const b = await call(partner.token, firmId, "POST", "/api/d5/research/saveResearchSession", body, key)
    const c = await call(partner.token, firmId, "POST", "/api/d5/research/saveResearchSession", body, key)
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(c.status).toBe(200)
    const sessionId = (a.body as { sessionId: string }).sessionId
    expect((b.body as { sessionId: string }).sessionId).toBe(sessionId)
    expect((c.body as { sessionId: string; reused?: boolean }).reused).toBe(true)
    const snap = await adminDb().collection("research_sessions").where("firmId", "==", firmId).get()
    expect(snap.size).toBe(1)
    const stored = snap.docs[0]!.data()
    expect(stored.items?.[0]?.citation).toBe("2099 SCMR 4401")
    expect(stored.items?.[0]?.verified).toBeUndefined()
  })

  it("privileged corpus in a no-matter session upgrades classification and blocks cleared associates", async () => {
    setCitationCorpusForTests(citationCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const saved = await call(partner.token, firmId, "POST", "/api/d5/research/saveResearchSession", {
      query: "privileged bail",
      mode: "cases",
      items: [{ corpusId: SECRET_ID }],
    })
    expect(saved.status).toBe(200)
    const sessionId = (saved.body as { sessionId: string }).sessionId
    const doc = await adminDb().collection("research_sessions").doc(sessionId).get()
    expect(doc.data()?.classification).toBe("privileged")
    const created = await call(partner.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether privileged bail applies?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await call(partner.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    const upgraded = await adminDb().collection("research_notes").doc(noteId).get()
    expect(upgraded.data()?.classification).toBe("privileged")
    const denied = await call(associate.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(denied.status).toBe(404)
  })

  it("runResearchNote adds corpus citations from the proposition search", async () => {
    setCitationCorpusForTests(citationCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(partner.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail is grantable under section 497 CrPC?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    const ran = await call(partner.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(ran.status).toBe(200)
    const note = (ran.body as { note?: { citationsInForce?: unknown[] } }).note
    expect((note?.citationsInForce ?? []).length).toBeGreaterThan(0)
  })

  it("cross-firm matter id returns uniform 404", async () => {
    const firmA = uniq("firm-a")
    const firmB = uniq("firm-b")
    const matterId = uniq("matter")
    const partnerA = await mintIdToken({ firmId: firmA, role: "partner", clearanceLevel: "privileged" })
    const partnerB = await mintIdToken({ firmId: firmB, role: "partner", clearanceLevel: "privileged" })
    await seedMatter(firmA, partnerA.uid, partnerA.uid, matterId)
    const out = await call(partnerB.token, firmB, "POST", "/api/d5/research/clarifyProposition", {
      text: "Cross firm probe",
      matterId,
    })
    expect(out.status).toBe(404)
  })

  it("subscribeTopic uses live matter classification", async () => {
    const firmId = uniq("firm")
    const matterId = uniq("matter")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await seedMatter(firmId, partner.uid, associate.uid, matterId)
    await adminDb().collection("matters").doc(matterId).update({ classification: "privileged" })
    const sub = await call(partner.token, firmId, "POST", "/api/d5/research/subscribeTopic", {
      topic: "Bail updates",
      matterId,
    })
    expect(sub.status).toBe(200)
    const subscriptionId = (sub.body as { subscriptionId: string }).subscriptionId
    const row = await adminDb().collection("research_subscriptions").doc(subscriptionId).get()
    expect(row.data()?.classification).toBe("privileged")
    expect(row.data()?.delivery).toBe("stored_only")
  })

  it("denies every path for legacy unlabelled privileged row after corpus withdrawal and rerun", async () => {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? rows : rows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(mutableCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const created = await call(author.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail applies on confidential facts?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    const unlabelledRow = {
      citationNo: 1,
      corpusId: SECRET_ID,
      citation: "2099 SCMR 4402",
      locator: "2099 SCMR 4402",
      score: 1,
      treatment: "OK",
      treatmentAlert: false,
    }
    const { FieldValue } = await import("firebase-admin/firestore")
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: FieldValue.delete(),
        citationsInForce: [unlabelledRow],
      })
    privilegedCorpusVisible = false
    const assertNoSecret = (body: unknown) => {
      const ids = ((body as { note?: { citationsInForce?: Array<{ corpusId?: string }> } }).note?.citationsInForce ??
        []) as Array<{ corpusId?: string }>
      expect(ids.some((row) => row.corpusId === SECRET_ID)).toBe(false)
    }
    const got = await call(author.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    assertNoSecret(got.body)
    const listed = await call(author.token, firmId, "GET", "/api/d5/research/listResearchNotes", { limit: "20" })
    expect(listed.status).toBe(200)
    const item = ((listed.body as { items?: Array<{ noteId: string; citationsInForce: Array<{ corpusId?: string }> }> }).items ?? []).find(
      (row) => row.noteId === noteId
    )
    expect(item?.citationsInForce.some((row) => row.corpusId === SECRET_ID) ?? false).toBe(false)
    const run1 = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(run1.status).toBe(200)
    assertNoSecret(run1.body)
    const rerun = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(rerun.status).toBe(404)
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.maxCitationClassification).toBe("privileged")
    const { readFileSync } = await import("node:fs")
    const { resolve } = await import("node:path")
    const { assertFails, initializeTestEnvironment } = await import("@firebase/rules-unit-testing")
    const { doc, getDoc, setDoc } = await import("firebase/firestore")
    const rules = readFileSync(resolve(__dirname, "../../firestore.rules"), "utf8")
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    const rulesEnv = await initializeTestEnvironment({
      projectId: "demo-sikander",
      firestore: { rules, host, port: Number(port) },
    })
    await rulesEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", firmId), { firmId, mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", author.uid), {
        firmId,
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
    })
    const partnerDb = rulesEnv
      .authenticatedContext(author.uid, { firmId, role: "associate", clearanceLevel: "confidential" })
      .firestore()
    await assertFails(getDoc(doc(partnerDb, "research_notes", noteId)))
    await rulesEnv.cleanup()
  })

  it("hides unlabelled legacy privileged citations on get, list and run paths", async () => {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? rows : rows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(mutableCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const created = await call(author.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail applies on confidential facts?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    const unlabelledRow = {
      citationNo: 1,
      corpusId: SECRET_ID,
      citation: "2099 SCMR 4402",
      locator: "2099 SCMR 4402",
      score: 1,
      treatment: "OK",
      treatmentAlert: false,
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: "privileged",
        citationsInForce: [unlabelledRow],
      })
    privilegedCorpusVisible = false
    const got = await call(author.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    expect((got.body as { note?: { citationsInForce?: unknown[] } }).note?.citationsInForce?.length ?? 0).toBe(0)
    const listed = await call(author.token, firmId, "GET", "/api/d5/research/listResearchNotes", { limit: "20" })
    expect(listed.status).toBe(200)
    const item = ((listed.body as { items?: Array<{ noteId: string; citationsInForce: unknown[] }> }).items ?? []).find(
      (row) => row.noteId === noteId
    )
    expect(item?.citationsInForce.length ?? -1).toBe(0)
    const run1 = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(run1.status).toBe(200)
    const run1Ids = ((run1.body as { note?: { citationsInForce?: Array<{ corpusId?: string }> } }).note?.citationsInForce ??
      []) as Array<{ corpusId?: string }>
    expect(run1Ids.some((row) => row.corpusId === SECRET_ID)).toBe(false)
    await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    const rerun = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(rerun.status).toBe(200)
    const rerunIds = ((rerun.body as { note?: { citationsInForce?: Array<{ corpusId?: string }> } }).note?.citationsInForce ??
      []) as Array<{ corpusId?: string }>
    expect(rerunIds.some((row) => row.corpusId === SECRET_ID)).toBe(false)
  })

  it("getResearchNote hides citations above caller clearance on legacy rows", async () => {
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const created = await call(author.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail applies on confidential facts?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: "privileged",
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: "2099 SCMR 4401",
            locator: "2099 SCMR 4401",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "privileged",
          },
        ],
      })
    const got = await call(author.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    expect((got.body as { note?: { citationsInForce?: unknown[] } }).note?.citationsInForce?.length ?? 0).toBe(0)
  })

  it("getResearchNote nextRunNo advances after each runResearchNote", async () => {
    setCitationCorpusForTests(citationCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(partner.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail is grantable under section 497 CrPC?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    const before = await call(partner.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect((before.body as { note?: { nextRunNo?: number } }).note?.nextRunNo).toBe(1)
    await call(partner.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    const mid = await call(partner.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect((mid.body as { note?: { nextRunNo?: number } }).note?.nextRunNo).toBe(2)
    await call(partner.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const after = await call(partner.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect((after.body as { note?: { nextRunNo?: number } }).note?.nextRunNo).toBe(3)
  })

  it("runNo 2 keeps privileged classification when corpus withdraws 2099 SCMR 4402 (monotonic)", async () => {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? rows : rows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(mutableCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const confidentialPartner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether privileged bail under 2099 SCMR 4402 applies?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    const run1 = await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(run1.status).toBe(200)
    const after1 = await adminDb().collection("research_notes").doc(noteId).get()
    expect(after1.data()?.classification).toBe("privileged")
    expect(
      (after1.data()?.citationsInForce as Array<{ corpusId?: string }> | undefined)?.some((c) => c.corpusId === SECRET_ID)
    ).toBe(true)
    privilegedCorpusVisible = false
    const run2 = await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    expect(run2.status).toBe(200)
    const after2 = await adminDb().collection("research_notes").doc(noteId).get()
    expect(after2.data()?.classification).toBe("privileged")
    const denied = await call(confidentialPartner.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(denied.status).toBe(404)
    expect(JSON.stringify(denied.body)).not.toContain("2099 SCMR 4402")
    expect(JSON.stringify(denied.body)).not.toContain(SECRET_ID)
  })

  it("replay after membership removal refuses clarify with no cached proposition bytes", async () => {
    const firmId = uniq("firm")
    const matterId = uniq("matter")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await seedMatter(firmId, partner.uid, associate.uid, matterId)
    const key = randomUUID()
    const first = await call(
      associate.token,
      firmId,
      "POST",
      "/api/d5/research/clarifyProposition",
      { text: "Whether bail applies on the facts", matterId, mode: "cases" },
      key
    )
    expect(first.status).toBe(200)
    expect((first.body as { proposition?: string }).proposition).toContain("Whether")
    await adminDb().collection("matter_members").doc(`${matterId}_${associate.uid}`).delete()
    const replay = await call(
      associate.token,
      firmId,
      "POST",
      "/api/d5/research/clarifyProposition",
      { text: "Whether bail applies on the facts", matterId, mode: "cases" },
      key
    )
    expect(replay.status).toBe(404)
    const prop = (replay.body as { proposition?: string }).proposition
    expect(prop === undefined || prop === "").toBe(true)
  })
})