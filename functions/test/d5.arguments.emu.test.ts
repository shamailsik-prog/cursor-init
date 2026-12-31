import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"

import { validateGroundedArgumentPoints } from "@/services/d5-1/argumentDraft"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"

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
    if (input.id === SECRET_ID) {
      return {
        ...detail(hit(SECRET_ID, "2099 SCMR 4402")),
        classification: "privileged",
        citation: "2099 SCMR 4402",
      }
    }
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
    validateGroundedArgumentPoints(
      points,
      new Set([PUBLIC_ID]),
      new Set(["2099 SCMR 4401"])
    )
    const exported = await call(partner.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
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
    expect(stolen.body).toEqual({ error: { code: "not_found" } })
  })

  const idempotentRoutes = [
    { path: "/api/d5/arguments/generateArguments", body: (noteId: string, matterId: string) => ({ noteId, matterId }) },
    { path: "/api/d5/arguments/generateCounter", body: (noteId: string, matterId: string) => ({ noteId, matterId }) },
    {
      path: "/api/d5/arguments/generateRebuttal",
      body: (noteId: string, matterId: string, setId: string) => ({ noteId, matterId, setId }),
    },
    {
      path: "/api/d5/arguments/exportArgumentSet",
      body: (_noteId: string, _matterId: string, setId: string) => ({ setId }),
    },
  ] as const

  async function seedPrivilegedNote(firmId: string, partnerUid: string, matterId: string) {
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-ARG-PR" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partnerUid}`)
      .set({ firmId, matterId, userId: partnerUid, role: "partner" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Privileged bail?",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "privileged",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: SECRET_ID,
          citation: "2099 SCMR 4402",
          locator: "p.12",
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

  it.each(idempotentRoutes)("$path clearance-drop replay returns 404 with no content", async (route) => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-clear")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, matterId)
    let setId = ""
    if (route.path.includes("Rebuttal") || route.path.includes("export")) {
      const bootstrap = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
        noteId,
        matterId,
      })
      setId = (bootstrap.body as { setId: string }).setId
    }
    const key = randomUUID()
    const payload =
      route.path.includes("Rebuttal") || route.path.includes("export")
        ? route.body(noteId, matterId, setId)
        : route.body(noteId, matterId)
    const first = await call(partner.token, firmId, "POST", route.path, payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("users").doc(partner.uid).update({ clearanceLevel: "confidential" })
    const lowered = await tokenAfterClearanceDrop(partner.email, {
      firmId,
      role: "partner",
      clearanceLevel: "confidential",
    })
    const replay = await call(lowered, firmId, "POST", route.path, payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    expect((replay.body as { setId?: unknown }).setId).toBeUndefined()
    expect((replay.body as { text?: unknown }).text).toBeUndefined()
  })

  it.each(idempotentRoutes)("$path membership revoke replay returns 404 with no content", async (route) => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-mem")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-ARG-M" })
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
    let setId = ""
    const bootstrap = await call(associate.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId,
      matterId,
    })
    setId = (bootstrap.body as { setId: string }).setId
    const key = randomUUID()
    const payload =
      route.path.includes("Rebuttal") || route.path.includes("export")
        ? route.body(noteId, matterId, setId)
        : route.body(noteId, matterId)
    const first = await call(associate.token, firmId, "POST", route.path, payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${matterId}_${associate.uid}`).delete()
    const replay = await call(associate.token, firmId, "POST", route.path, payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
  })

  it("monotonic classification survives privileged citation withdrawal on regenerate", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-mono")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-MONO" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    const privilegedRow = {
      citationNo: 1,
      corpusId: SECRET_ID,
      citation: "2099 SCMR 4402",
      locator: "p.88",
      score: 0.9,
      treatment: "VERIFIED",
      treatmentAlert: false,
      classification: "privileged",
    }
    await noteRef.set({
      firmId,
      proposition: "Privileged bail?",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "privileged",
      citationsInForce: [privilegedRow],
      removed: [],
      status: "active",
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const noteId = noteRef.id
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    await noteRef.update({
      citationsInForce: [],
      removed: [privilegedRow],
      maxCitationClassification: "privileged",
    })
    const regen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId, setId })
    expect(regen.status).toBe(200)
    const snap = await adminDb().collection("argument_sets").doc(setId).get()
    expect(snap.data()?.classification).toBe("privileged")
    expect(snap.data()?.maxCitationClassification).toBe("privileged")
    const deniedGet = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(deniedGet.status).toBe(404)
    expect(deniedGet.body).toEqual({ error: { code: "not_found" } })
    const deniedList = await call(associate.token, firmId, "GET", "/api/d5/arguments/listArgumentSets", { noteId })
    expect((deniedList.body as { items: unknown[] }).items).toEqual([])
    const deniedExport = await call(associate.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(deniedExport.status).toBe(404)
    expect(deniedExport.body).toEqual({ error: { code: "not_found" } })
    await expect(adminDb().collection("argument_sets").doc(setId).get()).resolves.toBeDefined()
  })
})