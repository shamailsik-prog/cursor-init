/**
 * ME Module 19 — guards that must fail when a matching mutant is applied (see scripts/me-r19-mutant-probe.sh).
 */
import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"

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
    headnotes: "",
    fullText: "",
    summary: "Discretionary bail.",
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment: "VERIFIED",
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

const corpus: CitationCorpus = {
  source: "public_corpus",
  async search(): Promise<CitationPage> {
    return {
      source: "public_corpus",
      items: [detail(hit(PUBLIC_ID, "2099 SCMR 4401", "public")), detail(hit(SECRET_ID, "2099 SCMR 4402", "privileged"))],
      nextCursor: null,
    }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    if (input.id === PUBLIC_ID) return detail(hit(PUBLIC_ID, "2099 SCMR 4401", "public"))
    if (input.id === SECRET_ID) return detail(hit(SECRET_ID, "2099 SCMR 4402", "privileged"))
    return null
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

async function seedPrivilegedNote(firmId: string, partnerUid: string, associateUid: string, matterId: string) {
  await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-ARG-P" })
  for (const [uid, role] of [
    [partnerUid, "partner"],
    [associateUid, "associate"],
  ] as const) {
    await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
  }
  const noteRef = adminDb().collection("research_notes").doc()
  await noteRef.set({
    firmId,
    proposition: "Privileged bail proposition?",
    matterIds: [matterId],
    classification: "confidential",
    maxCitationClassification: "privileged",
    citationsInForce: [
      {
        citationNo: 1,
        corpusId: SECRET_ID,
        citation: "2099 SCMR 4402",
        locator: "p.99",
        score: 0.9,
        treatment: "VERIFIED",
        treatmentAlert: false,
        classification: "privileged",
      },
    ],
    removed: [],
    status: "active",
    currentVersion: 1,
    createdBy: partnerUid,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return noteRef.id
}

describe.skipIf(!EMULATORS)("Module 19 argument mutant guards", () => {
  afterEach(() => {
    resetCitationCorpusForTests()
  })

  it("mutant R19-N1 guard: generateArguments replay redacts stored answer", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-n1")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const key = randomUUID()
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId }, key)
    expect(first.status).toBe(200)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId }, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true })
    expect((replay.body as { setId?: unknown }).setId).toBeUndefined()
    expect((replay.body as { pointCount?: unknown }).pointCount).toBeUndefined()
  })

  it("mutant R19-N2 guard: clearance drop on generateArguments replay is 404 not_found", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-n2")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const key = randomUUID()
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId }, key)
    expect(first.status).toBe(200)
    await adminDb().collection("users").doc(partner.uid).update({ clearanceLevel: "confidential" })
    const lowered = await tokenAfterClearanceDrop(partner.email, {
      firmId,
      role: "partner",
      clearanceLevel: "confidential",
    })
    const replay = await call(lowered, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId }, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
  })

  it("mutant R19-F1 guard: confidential caller cannot read privileged maxCitationClassification set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f1")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, associate.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const denied = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(denied.status).toBe(404)
    expect(denied.body).toEqual({ error: { code: "not_found" } })
    const listed = await call(associate.token, firmId, "GET", "/api/d5/arguments/listArgumentSets", { noteId })
    expect(listed.status).toBe(200)
    expect((listed.body as { items: unknown[] }).items).toEqual([])
    const exported = await call(associate.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(exported.status).toBe(404)
    expect(exported.body).toEqual({ error: { code: "not_found" } })
  })

  it("mutant R19-F2 guard: cross-firm get hides as 404 not_found", async () => {
    setCitationCorpusForTests(corpus)
    const firmA = uniq("firm-a")
    const firmB = uniq("firm-b")
    const partnerA = await mintIdToken({ firmId: firmA, role: "partner", clearanceLevel: "privileged" })
    const partnerB = await mintIdToken({ firmId: firmB, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmA, partnerA.uid, partnerA.uid, matterId)
    const gen = await call(partnerA.token, firmA, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const stolen = await call(partnerB.token, firmB, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(stolen.status).toBe(404)
    expect(stolen.body).toEqual({ error: { code: "not_found" } })
  })
})