import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"

import { validateGroundedArgumentPoints, type ArgumentPoint } from "@/services/d5-1/argumentDraft"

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
        treatment: "OK",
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

  const PROPOSITION_CITE_VARIANTS = [
    ["Bail per 2099 Scmr 4401", "2099 SCMR 4401"],
    ["Bail per 2099  scmr  4401", "2099 SCMR 4401"],
    ["Bail per SCMR 2099 4401", "2099 SCMR 4401"],
  ] as const

  it.each(PROPOSITION_CITE_VARIANTS)("generateArguments returns 200 for proposition cite (%s)", async (proposition, _citeLabel) => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg-gen-prop")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    await adminDb().collection("research_notes").doc(noteId).update({ proposition })
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(got.status).toBe(200)
  })

  it.each(PROPOSITION_CITE_VARIANTS)("generateCounter returns 200 when proposition cites anchored reporter (%s)", async (proposition, citeInBody) => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg-counter")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    await adminDb().collection("research_notes").doc(noteId).update({ proposition })
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    const counter = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId })
    expect(counter.status).toBe(200)
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    const bodies = (got.body as { set: { points: Array<{ body: string; kind: string }> } }).set.points.map((p) => p.body).join("\n")
    expect(bodies).toContain(citeInBody)
  })

  it.each(PROPOSITION_CITE_VARIANTS)("generateRebuttal returns 200 when proposition cites anchored reporter (%s)", async (proposition) => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg-rebut")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    await adminDb().collection("research_notes").doc(noteId).update({ proposition })
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId })
    const rebut = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateRebuttal", { noteId, matterId, setId })
    expect(rebut.status).toBe(200)
  })

  const UNGROUNDED_PROPOSITION_CASES = [
    ["fabricated alone", "Bail per 2099 SCMR 9997"],
    ["genuine plus fabricated", "Bail per 2099 SCMR 4401 and 2099 SCMR 9997"],
    ["near miss volume 44010", "Bail per 2099 SCMR 44010"],
    ["near miss volume 440", "Bail per 2099 SCMR 440"],
    ["fabricated PLD", "Bail per PLD 2099 SC 7777"],
    ["reporter-first fabricated", "Bail per SCMR 2099 9997"],
  ] as const

  it.each(UNGROUNDED_PROPOSITION_CASES)(
    "generateArguments returns 400 when note proposition has ungrounded cite (%s)",
    async (_label, proposition) => {
      setCitationCorpusForTests(corpus)
      const firmId = uniq("firm-arg-gen-bad-prop")
      const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
      const matterId = uniq("matter")
      const noteId = await seedNote(firmId, partner.uid, matterId)
      const setsBefore = (await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size
      await adminDb().collection("research_notes").doc(noteId).update({ proposition })
      const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
      expect(gen.status).toBe(400)
      expect(gen.body).toEqual({ error: { code: "invalid_request" } })
      const setsAfter = (await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size
      expect(setsAfter).toBe(setsBefore)
    }
  )

  it.each(UNGROUNDED_PROPOSITION_CASES)(
    "generateCounter returns 400 when note proposition has ungrounded cite (%s)",
    async (_label, proposition) => {
      setCitationCorpusForTests(corpus)
      const firmId = uniq("firm-arg-counter-bad-prop")
      const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
      const matterId = uniq("matter")
      const noteId = await seedNote(firmId, partner.uid, matterId)
      const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
      expect(gen.status).toBe(200)
      const setId = (gen.body as { setId: string }).setId
      const versionBefore = (await adminDb().collection("argument_sets").doc(setId).get()).data()?.currentVersion
      await adminDb().collection("research_notes").doc(noteId).update({ proposition })
      const counter = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId })
      expect(counter.status).toBe(400)
      expect((await adminDb().collection("argument_sets").doc(setId).get()).data()?.currentVersion).toBe(versionBefore)
    }
  )

  it.each(UNGROUNDED_PROPOSITION_CASES)(
    "generateRebuttal returns 400 when note proposition has ungrounded cite (%s)",
    async (_label, proposition) => {
      setCitationCorpusForTests(corpus)
      const firmId = uniq("firm-arg-rebut-bad-prop")
      const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
      const matterId = uniq("matter")
      const noteId = await seedNote(firmId, partner.uid, matterId)
      const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
      expect(gen.status).toBe(200)
      const setId = (gen.body as { setId: string }).setId
      await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId })
      const versionBefore = (await adminDb().collection("argument_sets").doc(setId).get()).data()?.currentVersion
      await adminDb().collection("research_notes").doc(noteId).update({ proposition })
      const rebut = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateRebuttal", { noteId, matterId, setId })
      expect(rebut.status).toBe(400)
      expect((await adminDb().collection("argument_sets").doc(setId).get()).data()?.currentVersion).toBe(versionBefore)
    }
  )

  it("getArgumentSet marks body when stored point quotes an ungrounded proposition", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg-read-bad-prop")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${associate.uid}`)
      .set({ firmId, matterId, userId: associate.uid, role: "associate" })
    const badProp = "Bail per 2099 SCMR 9997"
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    await adminDb().collection("research_notes").doc(noteId).update({ proposition: badProp })
    const poisonedBody = `On the record («${badProp}»), counsel should verify bail grounds before pleading.`
    await adminDb()
      .collection("argument_sets")
      .doc(setId)
      .update({
        points: [
          {
            pointId: "legacy-main",
            kind: "main",
            heading: "Bail",
            body: poisonedBody,
            statutoryBasis: null,
            authorities: [
              {
                corpusId: PUBLIC_ID,
                citation: "2099 SCMR 4401",
                locator: "p.12",
                treatment: "VERIFIED",
                treatmentAlert: false,
              },
            ],
            anticipatedJudicialResponse: null,
            status: "suggested",
            requiresVerification: false,
            linkedPointId: null,
          },
        ],
      })
    const got = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(got.status).toBe(200)
    const body = (got.body as { set: { points: Array<{ body: string; requiresVerification: boolean }> } }).set.points[0]!
      .body
    expect(body).toContain("[REQUIRES VERIFICATION]")
    expect((got.body as { set: { points: Array<{ requiresVerification: boolean }> } }).set.points[0]!.requiresVerification).toBe(
      true
    )
  })

  it("exportArgumentSet returns 400 when note proposition cites reporters outside the corpus", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-arg-export-bad-prop")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const badProp = "Bail per 2099 SCMR 9997"
    await adminDb().collection("research_notes").doc(noteId).update({ proposition: badProp })
    await adminDb()
      .collection("argument_sets")
      .doc(setId)
      .update({
        points: [
          {
            pointId: "legacy-main",
            kind: "main",
            heading: "Bail",
            body: `Ground tied to («${badProp}»).`,
            statutoryBasis: null,
            authorities: [
              {
                corpusId: PUBLIC_ID,
                citation: "2099 SCMR 4401",
                locator: "p.12",
                treatment: "VERIFIED",
                treatmentAlert: false,
              },
            ],
            anticipatedJudicialResponse: null,
            status: "suggested",
            requiresVerification: false,
            linkedPointId: null,
          },
        ],
      })
    const exported = await call(partner.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(exported.status).toBe(400)
    expect(exported.body).toEqual({ error: { code: "invalid_request" } })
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
      points as ArgumentPoint[],
      new Set([PUBLIC_ID]),
      new Set(["2099 SCMR 4401", "p.12"])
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
          treatment: "OK",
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

  type ReplayRoute = {
    path: string
    kind: "plain" | "bootstrap-set" | "bootstrap-set-point"
    build: (ctx: { noteId: string; matterId: string; setId: string; pointId: string }) => Record<string, unknown>
  }

  const idempotentRoutes: ReplayRoute[] = [
    {
      path: "/api/d5/arguments/generateArguments",
      kind: "plain",
      build: ({ noteId, matterId }) => ({ noteId, matterId }),
    },
    {
      path: "/api/d5/arguments/generateCounter",
      kind: "plain",
      build: ({ noteId, matterId }) => ({ noteId, matterId }),
    },
    {
      path: "/api/d5/arguments/generateRebuttal",
      kind: "bootstrap-set",
      build: ({ noteId, matterId, setId }) => ({ noteId, matterId, setId }),
    },
    {
      path: "/api/d5/arguments/exportArgumentSet",
      kind: "bootstrap-set",
      build: ({ setId }) => ({ setId }),
    },
    {
      path: "/api/d5/arguments/updateArgumentPoint",
      kind: "bootstrap-set-point",
      build: ({ setId, pointId }) => ({ setId, pointId, action: "accept" }),
    },
  ]

  async function replayBootstrap(
    token: string,
    firmId: string,
    route: ReplayRoute,
    noteId: string,
    matterId: string
  ): Promise<{ setId: string; pointId: string }> {
    let setId = ""
    let pointId = ""
    if (route.kind === "bootstrap-set" || route.kind === "bootstrap-set-point") {
      const bootstrap = await call(token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
      expect(bootstrap.status).toBe(200)
      setId = (bootstrap.body as { setId: string }).setId
    }
    if (route.kind === "bootstrap-set-point") {
      const got = await call(token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
      expect(got.status).toBe(200)
      const pts = (got.body as { set: { points: Array<{ pointId: string }> } }).set.points
      expect(pts.length).toBeGreaterThan(0)
      pointId = pts[0]!.pointId
    }
    return { setId, pointId }
  }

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
          treatment: "OK",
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
    const { setId, pointId } = await replayBootstrap(partner.token, firmId, route, noteId, matterId)
    const key = randomUUID()
    const payload = route.build({ noteId, matterId, setId, pointId })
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
    expect((replay.body as { set?: unknown }).set).toBeUndefined()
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
          treatment: "OK",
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
    const { setId, pointId } = await replayBootstrap(associate.token, firmId, route, noteId, matterId)
    const key = randomUUID()
    const payload = route.build({ noteId, matterId, setId, pointId })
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
      treatment: "OK",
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

  it("legacy argument set without maxCitationClassification fails closed for confidential caller", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-legacy")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-LEG" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteId = await seedNote(firmId, partner.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Legacy unlabeled set",
      classification: "confidential",
      points: [
        {
          pointId: "p1",
          kind: "main",
          heading: "Ground 1",
          body: "Grounded on public cite.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: PUBLIC_ID,
              citation: "2099 SCMR 4401",
              locator: PUBLIC_ID,
              treatment: "VERIFIED",
              treatmentAlert: false,
            },
          ],
          anticipatedJudicialResponse: null,
          status: "suggested",
          requiresVerification: false,
          linkedPointId: null,
        },
      ],
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const setId = setRef.id
    for (const path of [
      "/api/d5/arguments/getArgumentSet",
      "/api/d5/arguments/listArgumentSets",
      "/api/d5/arguments/exportArgumentSet",
      "/api/d5/arguments/listArgumentSetVersions",
    ] as const) {
      if (path.includes("listArgument")) {
        const out = await call(associate.token, firmId, "GET", path, path.includes("Versions") ? { setId } : { noteId })
        if (path.includes("Versions")) {
          expect(out.status).toBe(404)
        } else {
          expect(out.status).toBe(200)
          expect((out.body as { items: unknown[] }).items).toEqual([])
        }
      } else if (path.includes("export")) {
        const out = await call(associate.token, firmId, "POST", path, { setId })
        expect(out.status).toBe(404)
      } else {
        const out = await call(associate.token, firmId, "GET", path, { setId, noteId })
        expect(out.status).toBe(404)
      }
    }
  })

  it("stale stored confidential citation label cannot downgrade live privileged corpus on generate", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-stale")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-STALE" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Stale label bait?",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: SECRET_ID,
          citation: "2099 SCMR 4402",
          locator: "p.77",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "confidential",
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
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    expect((gen.body as { classification: string }).classification).toBe("privileged")
    const setId = (gen.body as { setId: string }).setId
    const got = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(got.status).toBe(404)
    expect(got.body).toEqual({ error: { code: "not_found" } })
    const exported = await call(associate.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(exported.status).toBe(404)
  })

  it("updateArgumentPoint edit rejects fabricated reporter citation in body", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-fake")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedNote(firmId, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    const setId = (gen.body as { setId: string }).setId
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    const pointId = (got.body as { set: { points: Array<{ pointId: string }> } }).set.points[0]!.pointId
    const edit = await call(partner.token, firmId, "POST", "/api/d5/arguments/updateArgumentPoint", {
      setId,
      pointId,
      action: "edit",
      body: "Per 2099 PLD SC 9999 (totally fabricated authority not on the note)",
    })
    expect(edit.status).toBe(400)
    expect(edit.body).toEqual({ error: { code: "invalid_request" } })
  })
})