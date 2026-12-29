/**
 * Targeted guards for ME R2 surviving mutants (each test should fail if its guard is disabled).
 */
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as permissionDecision from "@/platform/p5/permissionDecision"
import { adminAuth, adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { matterClassification, resetResearchOpsForTests, setResearchSourceForTests } from "../src/d5/researchOps"
import type { Caller } from "../src/p5/auth"
import { memoryResearchSource } from "@/services/d5-1/researchCorpus"
import { SpineStore } from "@/platform/spine/store"
import { seedJudgment } from "@/services/d4-2/draftingIntelligence"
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
  return { ...row, decisionDate: "2099-06-01", headnotes: "", fullText: "", summary: "", petitioner: null, respondent: null, judgeNames: [], casesCited: [], citing: [], statutes: [], aliases: [], treatment: "OK", overruledBy: null, source: "public_corpus", textAvailable: true, citingAvailable: true, statutesAvailable: true, linksAvailable: true, citingTruncated: false, textCaution: "none", confidence: 0.9, sourceTrust: "trusted" }
}

const corpusRows = [detail(hit(PUBLIC_ID, "2099 SCMR 4401", "public")), detail(hit(SECRET_ID, "2099 SCMR 4402", "privileged"))]

function bailStore(): SpineStore {
  const store = new SpineStore()
  seedJudgment(store, PUBLIC_ID, "Bail under section 497 CrPC synthetic", "division", "2099 SCMR 4401")
  seedJudgment(store, SECRET_ID, "Privileged bail synthetic", "division", "2099 SCMR 4402")
  return store
}

const corpus: CitationCorpus = {
  source: "public_corpus",
  async search(): Promise<CitationPage> {
    return { source: "public_corpus", items: corpusRows, nextCursor: null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    return corpusRows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
  },
  async landmarks(): Promise<LandmarkPage> {
    return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  },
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
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "x-firm-id": firmId,
        "idempotency-key": method === "POST" ? idempotencyKey || randomUUID() : "",
      },
      body: method === "POST" ? data : undefined,
      query: method === "GET" ? data : undefined,
      rawBody: Buffer.from(JSON.stringify(data)),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return { status: out.status, body: out.body }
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
    await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
  }
}

async function tokenAfterClearanceDrop(email: string, claims: Record<string, unknown>) {
  await adminAuth().getUserByEmail(email).then((u) => adminAuth().setCustomUserClaims(u.uid, claims))
  const res = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "emulator-pass-123", returnSecureToken: true }),
    }
  )
  const body = (await res.json()) as { idToken: string }
  return body.idToken
}

describe.skipIf(!EMULATORS)("ME R2 mutant guards (emulator)", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetCitationCorpusForTests()
    resetResearchOpsForTests()
  })

  it("mutant 1 guard: createResearchNote idempotency replay re-checks membership", async () => {
    setCitationCorpusForTests(corpus)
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
      "/api/d5/research/createResearchNote",
      { proposition: "Whether bail applies on the facts stated?", matterIds: [matterId] },
      key
    )
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${matterId}_${associate.uid}`).delete()
    const replay = await call(
      associate.token,
      firmId,
      "POST",
      "/api/d5/research/createResearchNote",
      { proposition: "Whether bail applies on the facts stated?", matterIds: [matterId] },
      key
    )
    expect(replay.status).toBe(404)
    expect((replay.body as { noteId?: string }).noteId).toBeUndefined()
  })

  it("mutant N1 guard: normal clarify idempotency replay is redacted (routes redactReplay)", async () => {
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const key = randomUUID()
    const probe = "CLARIFY_REDACT_PROBE_2099"
    const body = { text: `Whether bail applies on the facts with ${probe}`, mode: "cases" }
    const first = await call(partner.token, firmId, "POST", "/api/d5/research/clarifyProposition", body, key)
    expect(first.status).toBe(200)
    expect((first.body as { reading?: string }).reading ?? "").toContain(probe)
    const stored = await adminDb().collection("idempotency_keys").doc(`${firmId}_${key.toLowerCase()}`).get()
    expect(JSON.stringify(stored.data())).not.toContain(probe)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/research/clarifyProposition", body, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean; reused?: boolean }).redacted).toBe(true)
    expect((replay.body as { reused?: boolean }).reused).toBe(true)
    expect(JSON.stringify(replay.body)).not.toContain(probe)
  })

  it("mutant N2 guard: no-matter createResearchNote replay refuses after clearance drop (idempotency replayAccess)", async () => {
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const key = randomUUID()
    const proposition = "Whether privileged bail applies on the facts stated?"
    const first = await call(partner.token, firmId, "POST", "/api/d5/research/createResearchNote", { proposition }, key)
    expect(first.status).toBe(200)
    const idemRef = adminDb().collection("idempotency_keys").doc(`${firmId}_${key.toLowerCase()}`)
    const idemSnap = await idemRef.get()
    const prior = idemSnap.data()?.response as { status: number; body: Record<string, unknown> }
    await idemRef.update({
      response: {
        status: prior.status,
        body: {
          ...prior.body,
          classification: "privileged",
          matterIds: [],
          note: { classification: "privileged", matterIds: [] },
        },
      },
    })
    await adminDb().collection("users").doc(partner.uid).update({ clearanceLevel: "confidential" })
    const loweredToken = await tokenAfterClearanceDrop(partner.email, {
      firmId,
      role: "partner",
      clearanceLevel: "confidential",
    })
    const replay = await call(loweredToken, firmId, "POST", "/api/d5/research/createResearchNote", { proposition }, key)
    expect(replay.status).toBe(403)
    expect((replay.body as { error?: { code?: string } }).error?.code).toBe("clearance")
    expect((replay.body as { noteId?: string }).noteId).toBeUndefined()
  })

  it("mutant 3 guard: session item resolution drops corpus above caller clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm")
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const saved = await call(associate.token, firmId, "POST", "/api/d5/research/saveResearchSession", {
      query: "privileged probe",
      mode: "cases",
      items: [{ corpusId: SECRET_ID }],
    })
    expect(saved.status).toBe(200)
    expect((saved.body as { classification?: string }).classification).toBe("confidential")
    const sessionId = (saved.body as { sessionId: string }).sessionId
    const doc = await adminDb().collection("research_sessions").doc(sessionId).get()
    expect((doc.data()?.items as unknown[] | undefined)?.length ?? 0).toBe(0)
  })

  it("mutant 4 guard: no-matter save replay refuses when session label exceeds clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const key = randomUUID()
    const body = { query: "privileged bail shelf", mode: "cases", items: [{ corpusId: SECRET_ID }] }
    const first = await call(partner.token, firmId, "POST", "/api/d5/research/saveResearchSession", body, key)
    expect(first.status).toBe(200)
    expect((first.body as { classification?: string }).classification).toBe("privileged")
    await adminDb().collection("users").doc(partner.uid).update({ clearanceLevel: "confidential" })
    const loweredToken = await tokenAfterClearanceDrop(partner.email, {
      firmId,
      role: "partner",
      clearanceLevel: "confidential",
    })
    const replay = await call(loweredToken, firmId, "POST", "/api/d5/research/saveResearchSession", body, key)
    expect(replay.status).toBe(404)
  })

  it("mutant MC-N1 guard: monotonic classification keeps stored in-force citation labels", async () => {
    const liveDowngraded: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: corpusRows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        const row = corpusRows.find((r) => r.id === input.id || r.citation === input.citation)
        if (!row) return null
        if (row.id === SECRET_ID) {
          return { ...row, classification: "confidential" }
        }
        return row
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(liveDowngraded)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether stored in-force label beats live downgrade?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            classification: "privileged",
          },
        ],
      })
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("mutant MC-N2 guard: monotonic classification keeps stored labels on removed rows", async () => {
    const liveDowngraded: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: corpusRows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        const row = corpusRows.find((r) => r.id === input.id || r.citation === input.citation)
        if (!row) return null
        if (row.id === SECRET_ID) return { ...row, classification: "confidential" }
        return row
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(liveDowngraded)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether removed-row stored label beats live downgrade?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: FieldValue.delete(),
        citationsInForce: [],
        removed: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            classification: "privileged",
          },
        ],
      })
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  async function seedLegacyUnlabelledPrivilegedNoMax(
    firmId: string,
    authorToken: string,
    corpusForSeed: CitationCorpus = corpus
  ) {
    setCitationCorpusForTests(corpusForSeed)
    const created = await call(authorToken, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Legacy unlabelled privileged row?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: FieldValue.delete(),
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            locator: "2099 SCMR 4402",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
          },
        ],
      })
    return noteId
  }

  async function seedUnlabelledPrivilegedLegacy(firmId: string, authorToken: string) {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? corpusRows : corpusRows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return corpusRows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    const noteId = await seedLegacyUnlabelledPrivilegedNoMax(firmId, authorToken, mutableCorpus)
    privilegedCorpusVisible = false
    setCitationCorpusForTests(mutableCorpus)
    return noteId
  }

  function citationCorpusIdsInForce(body: unknown): string[] {
    const note = (body as { note?: { citationsInForce?: Array<{ corpusId?: string }> } }).note
    return (note?.citationsInForce ?? []).map((row) => row.corpusId ?? "")
  }

  it("mutant filter-get guard: getResearchNote filters citations for caller clearance", async () => {
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const noteId = await seedUnlabelledPrivilegedLegacy(firmId, author.token)
    const got = await call(author.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    expect((got.body as { note?: { citationsInForce?: unknown[] } }).note?.citationsInForce?.length ?? 1).toBe(0)
  })

  it("mutant filter-list guard: listResearchNotes filters citations for caller clearance", async () => {
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const noteId = await seedUnlabelledPrivilegedLegacy(firmId, author.token)
    const listed = await call(author.token, firmId, "GET", "/api/d5/research/listResearchNotes", { limit: "20" })
    expect(listed.status).toBe(200)
    const item = ((listed.body as { items?: Array<{ noteId: string; citationsInForce: unknown[] }> }).items ?? []).find(
      (row) => row.noteId === noteId
    )
    expect(item?.citationsInForce.length ?? 1).toBe(0)
  })

  it("mutant filter-run-create guard: runResearchNote filters citations on new run", async () => {
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const noteId = await seedUnlabelledPrivilegedLegacy(firmId, author.token)
    const run = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(run.status).toBe(200)
    expect((run.body as { note?: { citationsInForce?: unknown[] } }).note?.citationsInForce?.length ?? 1).toBe(0)
  })

  it("mutant filter-removed guard: getResearchNote filters removed citations for caller clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const created = await call(author.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Removed-row filter probe?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        maxCitationClassification: "privileged",
        citationsInForce: [],
        removed: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            locator: "2099 SCMR 4402",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "privileged",
          },
        ],
      })
    const got = await call(author.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    expect((got.body as { note?: { removed?: Array<{ corpusId?: string }> } }).note?.removed?.length ?? 1).toBe(0)
  })

  it("mutant version-max guard: runResearchNote stores true maxCitationClassification on version rows", async () => {
    setCitationCorpusForTests(corpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether privileged bail under 2099 SCMR 4402 applies?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    const versionSnap = await adminDb().collection("research_note_versions").where("noteId", "==", noteId).get()
    const version = versionSnap.docs.map((d) => d.data()).find((row) => row.version === 2)
    expect(version?.maxCitationClassification).toBe("privileged")
  })

  it("mutant monotonic-note-label guard: noteMonotonicClassification keeps note classification in the max", async () => {
    const liveDowngraded: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: [detail(hit(PUBLIC_ID, "2099 SCMR 4401", "public"))], nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        const row = corpusRows.find((r) => r.id === input.id || r.citation === input.citation)
        if (!row) return null
        return { ...row, classification: "confidential" }
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(liveDowngraded)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether downgraded label must not drop privileged note?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "privileged",
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: "2099 SCMR 4401",
            locator: "2099 SCMR 4401",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "confidential",
          },
        ],
      })
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("mutant unresolved-row-contrib guard: withdrawn unlabelled rows still resolve for privileged callers", async () => {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? corpusRows : corpusRows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return corpusRows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(mutableCorpus)
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Unlabelled row fail-closed for elevated reader?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            locator: "2099 SCMR 4402",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
          },
        ],
      })
    privilegedCorpusVisible = false
    setCitationCorpusForTests(mutableCorpus)
    const got = await call(elevated.token, firmId, "GET", "/api/d5/research/getResearchNote", { noteId })
    expect(got.status).toBe(200)
    const inForce = (got.body as { note?: { citationsInForce?: Array<{ corpusId?: string }> } }).note?.citationsInForce ?? []
    expect(inForce.some((row) => row.corpusId === SECRET_ID)).toBe(true)
  })

  it("mutant corpus-id-unresolved guard: unresolvable corpus ids keep aggregate max at prior floor", async () => {
    let privilegedCorpusVisible = true
    const mutableCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        const items = privilegedCorpusVisible ? corpusRows : corpusRows.filter((r) => r.id !== SECRET_ID)
        return { source: "public_corpus", items, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedCorpusVisible) return null
        return corpusRows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(mutableCorpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether withdrawn corpus id still counts?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        citationsInForce: [],
        removed: [
          {
            citationNo: 1,
            corpusId: SECRET_ID,
            citation: "2099 SCMR 4402",
            locator: "2099 SCMR 4402",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "confidential",
          },
        ],
      })
    privilegedCorpusVisible = false
    setCitationCorpusForTests(mutableCorpus)
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("mutant filter-run-repeat guard: runResearchNote filters citations on duplicate run replay", async () => {
    const firmId = uniq("firm")
    const author = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const noteId = await seedUnlabelledPrivilegedLegacy(firmId, author.token)
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        runLog: [{ key: `${noteId}:1`, at: new Date().toISOString(), added: 0 }],
      })
    const replay = await call(author.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    expect(replay.status).toBe(200)
    expect(citationCorpusIdsInForce(replay.body).includes(SECRET_ID)).toBe(false)
  })

  it("mutant MC-N3 guard: monotonic classification includes extra corpus id labels", async () => {
    setCitationCorpusForTests(corpus)
    setResearchSourceForTests(memoryResearchSource(bailStore()))
    const firmId = uniq("firm")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const created = await call(elevated.token, firmId, "POST", "/api/d5/research/createResearchNote", {
      proposition: "Whether bail under 2099 SCMR 4401 applies?",
    })
    const noteId = (created.body as { noteId: string }).noteId
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 1 })
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        classification: "confidential",
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: "2099 SCMR 4401",
            locator: "2099 SCMR 4401",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "public",
          },
        ],
      })
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({ proposition: "Whether privileged bail under 2099 SCMR 4402 applies?" })
    await call(elevated.token, firmId, "POST", "/api/d5/research/runResearchNote", { noteId, runNo: 2 })
    const stored = await adminDb().collection("research_notes").doc(noteId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("mutant 5 guard: matterClassification enforces caller clearance on privileged matters", async () => {
    const firmId = uniq("firm")
    const matterId = uniq("matter")
    const elevated = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const confidentialPartner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
    await seedMatter(firmId, elevated.uid, confidentialPartner.uid, matterId)
    await adminDb().collection("matters").doc(matterId).update({ classification: "privileged" })
    const caller: Caller = {
      uid: confidentialPartner.uid,
      firmId,
      role: "partner",
      clearanceLevel: "confidential",
    }
    vi.spyOn(permissionDecision, "decide").mockReturnValue({ allow: true, reason: "ok" })
    await expect(matterClassification(caller, matterId)).rejects.toMatchObject({ status: 404 })
  })
})