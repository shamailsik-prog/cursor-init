import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"

function hit(id: string, citation: string): CitationHit {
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
    classification: "public",
  }
}

function detail(row: CitationHit): CitationDetail {
  return {
    ...row,
    decisionDate: "2099-06-01",
    headnotes: "",
    fullText: "",
    summary: "Discretionary bail where flight risk is low.",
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
    return { source: "public_corpus", items: [detail(hit(PUBLIC_ID, "2099 SCMR 4401"))], nextCursor: null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    if (input.id === PUBLIC_ID) return detail(hit(PUBLIC_ID, "2099 SCMR 4401"))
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
  return { status: out.status, body: out.body, headers: out.headers }
}

async function seedNote(firmId: string, partnerUid: string, matterId: string) {
  const noteRef = adminDb().collection("research_notes").doc()
  await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-ARG-1" })
  await adminDb()
    .collection("matter_members")
    .doc(`${matterId}_${partnerUid}`)
    .set({ firmId, matterId, userId: partnerUid, role: "partner" })
  await noteRef.set({
    firmId,
    proposition: "Whether bail is grantable?",
    matterIds: [matterId],
    classification: "confidential",
    maxCitationClassification: "public",
    citationsInForce: [
      {
        citationNo: 1,
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 4401",
        locator: "p.12",
        score: 0.9,
        treatment: "VERIFIED",
        treatmentAlert: false,
        classification: "public",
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

describe.skipIf(!EMULATORS)("Module 19 arguments workspace", () => {
  afterEach(() => {
    resetCitationCorpusForTests()
  })

  it("generateArguments builds grounded main points and export returns markdown", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId,
      matterId,
    })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    expect(setId).toBeTruthy()
    const fetched = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(fetched.status).toBe(200)
    const points = (
      fetched.body as { set: { points: Array<{ body: string; authorities: Array<{ corpusId: string }> }> } }
    ).set.points
    expect(points.length).toBeGreaterThan(0)
    expect(points[0]!.authorities[0]!.corpusId).toBe(PUBLIC_ID)
    expect(points[0]!.body).toContain("2099 SCMR 4401")
    const exported = await call(partner.token, firmId, "GET", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(exported.status).toBe(200)
    expect((exported.body as { text: string }).text).toContain("# Argument set")
    expect(exported.headers["cache-control"]).toBe("no-store")
  })

  it("idempotent generateArguments replay is redacted (routes redactReplay)", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg2")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    const key = randomUUID()
    const first = await call(
      partner.token,
      firmId,
      "POST",
      "/api/d5/arguments/generateArguments",
      { noteId, matterId },
      key
    )
    expect(first.status).toBe(200)
    const setId = (first.body as { setId?: string }).setId
    expect(setId).toBeTruthy()
    const replay = await call(
      partner.token,
      firmId,
      "POST",
      "/api/d5/arguments/generateArguments",
      { noteId, matterId },
      key
    )
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean; reused?: boolean }).redacted).toBe(true)
    expect((replay.body as { reused?: boolean }).reused).toBe(true)
    expect((replay.body as { setId?: string }).setId).toBeUndefined()
  })

  it("generateArguments replay returns 404 after matter membership removed", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg3")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-ARG-2" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${associate.uid}`)
      .set({ firmId, matterId, userId: associate.uid, role: "associate" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Whether bail is grantable?",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.12",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "public",
        },
      ],
      removed: [],
      status: "active",
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const noteId = noteRef.id
    const key = randomUUID()
    const first = await call(
      associate.token,
      firmId,
      "POST",
      "/api/d5/arguments/generateArguments",
      { noteId, matterId },
      key
    )
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${matterId}_${associate.uid}`).delete()
    const replay = await call(
      associate.token,
      firmId,
      "POST",
      "/api/d5/arguments/generateArguments",
      { noteId, matterId },
      key
    )
    expect(replay.status).toBe(404)
    expect((replay.body as { setId?: string }).setId).toBeUndefined()
  })

  it("cross-firm getArgumentSet returns 404", async () => {
    setCitationCorpusForTests(corpus)
    const firmA = uniq("firm-a")
    const firmB = uniq("firm-b")
    const partnerA = await mintIdToken({ firmId: firmA, role: "partner", clearanceLevel: "privileged" })
    const partnerB = await mintIdToken({ firmId: firmB, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmA, partnerA.uid, matterId)
    const gen = await call(partnerA.token, firmA, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const stolen = await call(partnerB.token, firmB, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(stolen.status).toBe(404)
    expect(stolen.body).toEqual({ error: "not_found" })
  })
})