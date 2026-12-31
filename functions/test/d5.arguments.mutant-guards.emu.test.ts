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

  it("mutant R19-M11 guard: assertCanSeeSet denies under-cleared associate on privileged maxCitation set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m11")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M11" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Public note for set gate",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "M11 clearance",
      classification: "confidential",
      maxCitationClassification: "privileged",
      points: [],
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const setId = setRef.id
    const denied = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-F1 guard: confidential caller cannot read privileged maxCitationClassification set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f1")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, associate.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Label gate",
      classification: "confidential",
      maxCitationClassification: "privileged",
      points: [
        {
          pointId: "p-public",
          kind: "main",
          heading: "Ground",
          body: "Public ground only.",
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

  it("mutant R19-N3 guard: updateArgumentPoint replay is redacted without set payload", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-n3")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    const pointId = (got.body as { set: { points: Array<{ pointId: string }> } }).set.points[0]!.pointId
    const key = randomUUID()
    const payload = { setId, pointId, action: "accept" as const }
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/updateArgumentPoint", payload, key)
    expect(first.status).toBe(200)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/arguments/updateArgumentPoint", payload, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean; reused?: boolean }).redacted).toBe(true)
    expect((replay.body as { set?: { points?: unknown } }).set).toBeUndefined()
    expect((replay.body as { matterIds?: unknown }).matterIds).toBeDefined()
  })

  it("mutant R19-F3 guard: unlabeled privileged set is not readable at confidential clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f3")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, associate.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Missing maxCitation label",
      classification: "confidential",
      points: [
        {
          pointId: "p-public",
          kind: "main",
          heading: "Ground",
          body: "Public ground only.",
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
    const denied = await call(associate.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-F4 guard: stale stored confidential cannot surface privileged generated points", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f4")
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-F4" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${associate.uid}`)
      .set({ firmId, matterId, userId: associate.uid, role: "associate" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Stale label",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "public",
        },
        {
          citationNo: 2,
          corpusId: SECRET_ID,
          citation: "2099 SCMR 4402",
          locator: "p.2",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "confidential",
        },
      ],
      removed: [],
      status: "active",
      currentVersion: 1,
      createdBy: associate.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const noteId = noteRef.id
    const gen = await call(associate.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    expect(gen.status).toBe(200)
    expect((gen.body as { pointCount: number }).pointCount).toBe(1)
  })

  it("mutant R19-F5 guard: classification cannot downgrade on regenerate", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f5")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    await adminDb().collection("research_notes").doc(noteId).update({
      citationsInForce: [],
      removed: [],
      maxCitationClassification: "public",
      classification: "public",
    })
    const regen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId, setId })
    expect(regen.status).toBe(200)
    const snap = await adminDb().collection("argument_sets").doc(setId).get()
    expect(snap.data()?.classification).toBe("privileged")
  })

  it("mutant R19-F6 guard: export enforces live authority clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f6")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-F6" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Export clearance",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "public",
        },
        {
          citationNo: 2,
          corpusId: SECRET_ID,
          citation: "2099 SCMR 4402",
          locator: "p.2",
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
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Authority gate",
      classification: "confidential",
      maxCitationClassification: "confidential",
      points: [
        {
          pointId: "p-sec",
          kind: "main",
          heading: "Ground",
          body: "Uses privileged authority.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: SECRET_ID,
              citation: "2099 SCMR 4402",
              locator: SECRET_ID,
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
    const exported = await call(associate.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId })
    expect(exported.status).toBe(404)
  })

  it("mutant R19-F7 guard: listArgumentSetVersions enforces per-version clearance", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f7")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, associate.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    const setId = setRef.id
    const publicPoint = {
      pointId: "p-public",
      kind: "main",
      heading: "Ground",
      body: "Public ground only.",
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
    }
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Version gate",
      classification: "confidential",
      maxCitationClassification: "confidential",
      points: [publicPoint],
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await adminDb()
      .collection("argument_set_versions")
      .doc(`${setId}_1`)
      .set({
        firmId,
        setId,
        version: 1,
        classification: "privileged",
        maxCitationClassification: "privileged",
        points: [publicPoint],
        author: partner.uid,
        changedFields: ["points"],
        createdAt: new Date(),
      })
    const denied = await call(associate.token, firmId, "GET", "/api/d5/arguments/listArgumentSetVersions", { setId })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-F8 guard: update edit rejects fabricated PLD citation", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-f8")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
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
  })

  it("mutant R19-M03 guard: generateRebuttal replay is redacted", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m03")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId })
    const key = randomUUID()
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateRebuttal", { noteId, matterId, setId }, key)
    expect(first.status).toBe(200)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateRebuttal", { noteId, matterId, setId }, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean }).redacted).toBe(true)
    expect((replay.body as { setId?: unknown }).setId).toBeUndefined()
  })

  it("mutant R19-M09 guard: intern without research permission is denied", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m09")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M09" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [intern.uid, "intern"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Intern channel",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const setsBefore = (await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size
    const effectsBefore = (await adminDb().collection("idempotency_effects").where("firmId", "==", firmId).get()).size
    const denied = await call(intern.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
    })
    expect([403, 404]).toContain(denied.status)
    expect((await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size).toBe(setsBefore)
    expect((await adminDb().collection("idempotency_effects").where("firmId", "==", firmId).get()).size).toBe(effectsBefore)
    const allowed = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId,
    })
    expect(allowed.status).toBe(200)
  })

  it("mutant R19-M12 guard: non-member cannot getArgumentSet on matter-scoped set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m13")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M13" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Matter set",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId,
    })
    const setId = (gen.body as { setId: string }).setId
    const denied = await call(outsider.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId: noteRef.id })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-M18 guard: non-member cannot updateArgumentPoint on matter-scoped set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m18")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M18" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${outsider.uid}`)
      .set({ firmId, matterId, userId: outsider.uid, role: "associate" })
    const otherMatter = uniq("matter-other")
    await adminDb()
      .collection("matters")
      .doc(otherMatter)
      .set({ firmId, title: "Other", classification: "confidential", matterNo: "M-M18B" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Update gate",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId,
    })
    const setId = (gen.body as { setId: string }).setId
    await adminDb().collection("argument_sets").doc(setId).update({ matterIds: [otherMatter] })
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId: noteRef.id })
    const pointId = (got.body as { set: { points: Array<{ pointId: string }> } }).set.points[0]!.pointId
    const denied = await call(outsider.token, firmId, "POST", "/api/d5/arguments/updateArgumentPoint", {
      setId,
      pointId,
      action: "accept",
    })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-M23 guard: version snapshot keeps monotonic classification labels", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m23")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const ver = await adminDb().collection("argument_set_versions").doc(`${setId}_1`).get()
    expect(ver.data()?.classification).toBe("privileged")
    expect(ver.data()?.maxCitationClassification).toBe("privileged")
  })

  it("mutant R19-M30 guard: listArgumentSetVersions requires parent set", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m30")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    const orphanId = uniq("orphan-set")
    await adminDb().collection("argument_set_versions").doc(`${orphanId}_1`).set({
      firmId,
      setId: orphanId,
      version: 1,
      classification: "confidential",
      maxCitationClassification: "confidential",
      author: partner.uid,
      changedFields: ["points"],
      proposition: "Orphan",
      points: [],
    })
    const denied = await call(partner.token, firmId, "GET", "/api/d5/arguments/listArgumentSetVersions", { setId: orphanId })
    expect(denied.status).toBe(404)
  })

  it("mutant stale-label guard: getArgumentSet returns effective classification not stale stored label", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-stale")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    await adminDb().collection("argument_sets").doc(setId).update({ classification: "public" })
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(got.status).toBe(200)
    expect((got.body as { set: { classification: string } }).set.classification).toBe("privileged")
  })

  it("mutant R19-M13 guard: under-cleared caller cannot reach matter note for arguments", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m13clr")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M13C" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Privileged note",
      matterIds: [matterId],
      classification: "privileged",
      maxCitationClassification: "privileged",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: SECRET_ID,
          citation: "2099 SCMR 4402",
          locator: "p.1",
          score: 0.9,
          treatment: "VERIFIED",
          treatmentAlert: false,
          classification: "privileged",
        },
      ],
      removed: [],
      status: "active",
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const denied = await call(associate.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId,
    })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-M15 guard: getArgumentSet rejects noteId mismatch", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m15")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const boundNoteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const decoyRef = adminDb().collection("research_notes").doc()
    await decoyRef.set({
      firmId,
      proposition: "Decoy note",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: boundNoteId,
      matterId,
    })
    const setId = (gen.body as { setId: string }).setId
    const wrong = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", {
      setId,
      noteId: decoyRef.id,
    })
    expect(wrong.status).toBe(404)
  })

  it("mutant R19-M36 guard: stale-label associate update cannot persist privileged authority accept", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m36")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M36" })
    for (const [uid, role] of [
      [partner.uid, "partner"],
      [associate.uid, "associate"],
    ] as const) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, role })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Stale label accept bait?",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "confidential",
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
    const setId = (gen.body as { setId: string }).setId
    await adminDb().collection("argument_sets").doc(setId).update({
      classification: "confidential",
      maxCitationClassification: "confidential",
    })
    await adminDb().collection("research_notes").doc(noteId).update({
      classification: "confidential",
      maxCitationClassification: "confidential",
    })
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    const pointId = (got.body as { set: { points: Array<{ pointId: string }> } }).set.points[0]!.pointId
    const setRef = adminDb().collection("argument_sets").doc(setId)
    const beforeVersion = (await setRef.get()).data()?.currentVersion
    const versionsBefore = (await adminDb().collection("argument_set_versions").where("setId", "==", setId).get()).size
    const effectsBefore = (await adminDb().collection("idempotency_effects").where("firmId", "==", firmId).get()).size
    const pointBefore = (got.body as { set: { points: Array<{ status: string }> } }).set.points[0]!.status
    const denied = await call(associate.token, firmId, "POST", "/api/d5/arguments/updateArgumentPoint", {
      setId,
      pointId,
      action: "accept",
    })
    expect(denied.status).toBe(404)
    expect((await setRef.get()).data()?.currentVersion).toBe(beforeVersion)
    expect((await adminDb().collection("argument_set_versions").where("setId", "==", setId).get()).size).toBe(versionsBefore)
    expect((await adminDb().collection("idempotency_effects").where("firmId", "==", firmId).get()).size).toBe(effectsBefore)
    const afterGot = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect((afterGot.body as { set: { points: Array<{ status: string }> } }).set.points[0]!.status).toBe(pointBefore)
  })

  it("mutant R19-M40 guard: fourth matterId on note is rejected", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m40")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    const matterIds = [uniq("m1"), uniq("m2"), uniq("m3"), uniq("m4")]
    for (const matterId of matterIds) {
      await adminDb().collection("matters").doc(matterId).set({ firmId, title: "Bail", classification: "confidential", matterNo: matterId })
      await adminDb()
        .collection("matter_members")
        .doc(`${matterId}_${partner.uid}`)
        .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    }
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Too many matters",
      matterIds,
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const denied = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId: matterIds[0],
    })
    expect(denied.status).toBe(400)
  })

  it("mutant R19-M44 guard: set missing maxCitationClassification is 404 on get/export/listVersions", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-legacy")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Legacy",
      classification: "confidential",
      points: [],
      currentVersion: 1,
      createdBy: partner.uid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const setId = setRef.id
    for (const [method, path, body] of [
      ["GET", "/api/d5/arguments/getArgumentSet", { setId, noteId }] as const,
      ["POST", "/api/d5/arguments/exportArgumentSet", { setId }] as const,
      ["GET", "/api/d5/arguments/listArgumentSetVersions", { setId }] as const,
    ]) {
      const res = await call(partner.token, firmId, method, path, body as Record<string, unknown>)
      expect(res.status, `${method} ${path}`).toBe(404)
    }
    const listed = await call(partner.token, firmId, "GET", "/api/d5/arguments/listArgumentSets", { noteId })
    expect(listed.status).toBe(200)
    expect((listed.body as { items: unknown[] }).items).toHaveLength(0)
  })

  it("mutant R19-M41 guard: getArgumentSet softens legacy VERIFIED ghost authority", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m41")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Read soften",
      classification: "confidential",
      maxCitationClassification: "public",
      points: [
        {
          pointId: "legacy",
          kind: "main",
          heading: "Ground",
          body: "Body.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: PUBLIC_ID,
              citation: "2099 PLD 7777",
              locator: "p.1",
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
    const got = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", { setId, noteId })
    expect(got.status).toBe(200)
    const auth = (got.body as { set: { points: Array<{ authorities: Array<{ treatment: string }>; requiresVerification: boolean }> } }).set
      .points[0]!.authorities[0]!
    expect(auth.treatment).toBe("UNVERIFIED")
    expect((got.body as { set: { points: Array<{ requiresVerification: boolean }> } }).set.points[0]!.requiresVerification).toBe(true)
  })

  it("mutant R19-M42 guard: listArgumentSets marks fabricated authority citation on stored point", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m42")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "M42",
      classification: "confidential",
      maxCitationClassification: "public",
      points: [
        {
          pointId: "legacy",
          kind: "main",
          heading: "Ground",
          body: "Body.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: PUBLIC_ID,
              citation: "Totally fabricated authority",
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
    const listed = await call(partner.token, firmId, "GET", "/api/d5/arguments/listArgumentSets", { noteId })
    expect(listed.status).toBe(200)
    const row = (listed.body as { items: Array<{ setId: string; points: Array<{ authorities: Array<{ treatment: string }> }> }> }).items.find(
      (i) => i.setId === setId
    )
    expect(row).toBeTruthy()
    expect(row!.points[0]!.authorities[0]!.treatment).toBe("UNVERIFIED")
  })

  it("mutant R19-M40prop guard: generateArguments rejects ungrounded proposition cite", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m40prop")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M40P" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Bail per 2099 SCMR 9997",
      matterIds: [matterId],
      classification: "confidential",
      maxCitationClassification: "public",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const setsBefore = (await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
      matterId,
    })
    expect(gen.status).toBe(400)
    expect(gen.body).toEqual({ error: { code: "invalid_request" } })
    expect((await adminDb().collection("argument_sets").where("firmId", "==", firmId).get()).size).toBe(setsBefore)
  })

  it("mutant R19-M14 guard: non-member cannot load matter note without matterId (visibleNote)", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m14")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M14" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Matter note",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const denied = await call(outsider.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
    })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-M02 guard: generateCounter replay is redacted", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m02")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const key = randomUUID()
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId }, key)
    expect(first.status).toBe(200)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateCounter", { noteId, matterId, setId }, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean }).redacted).toBe(true)
    expect((replay.body as { setId?: unknown }).setId).toBeUndefined()
  })

  it("mutant R19-M04 guard: exportArgumentSet replay is redacted", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m04")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const gen = await call(partner.token, firmId, "POST", "/api/d5/arguments/generateArguments", { noteId, matterId })
    const setId = (gen.body as { setId: string }).setId
    const key = randomUUID()
    const first = await call(partner.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId }, key)
    expect(first.status).toBe(200)
    const replay = await call(partner.token, firmId, "POST", "/api/d5/arguments/exportArgumentSet", { setId }, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean }).redacted).toBe(true)
    expect((replay.body as { text?: unknown }).text).toBeUndefined()
  })

  it("mutant R19-M12V guard: non-member cannot load matter note without matterId (visibleNote)", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m12")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Arg firm", dataResidency: "PK", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Bail", classification: "confidential", matterNo: "M-M12" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, role: "partner" })
    const noteRef = adminDb().collection("research_notes").doc()
    await noteRef.set({
      firmId,
      proposition: "Matter note",
      matterIds: [matterId],
      classification: "confidential",
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
          locator: "p.1",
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
    const denied = await call(outsider.token, firmId, "POST", "/api/d5/arguments/generateArguments", {
      noteId: noteRef.id,
    })
    expect(denied.status).toBe(404)
  })

  it("mutant R19-M34 guard: fabricated corpus id on stored point is 404 on get", async () => {
    setCitationCorpusForTests(corpus)
    const firmId = uniq("firm-m19-m34")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const matterId = uniq("matter")
    const noteId = await seedPrivilegedNote(firmId, partner.uid, partner.uid, matterId)
    const fakeId = "33333333-3333-4333-8333-333333333333"
    const setRef = adminDb().collection("argument_sets").doc()
    await setRef.set({
      firmId,
      noteId,
      matterIds: [matterId],
      proposition: "Fake authority",
      classification: "confidential",
      maxCitationClassification: "confidential",
      points: [
        {
          pointId: "p-fake",
          kind: "main",
          heading: "Ground",
          body: "Synthetic.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: fakeId,
              citation: "2099 SCMR 9999",
              locator: fakeId,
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
    const denied = await call(partner.token, firmId, "GET", "/api/d5/arguments/getArgumentSet", {
      setId: setRef.id,
      noteId,
    })
    expect(denied.status).toBe(404)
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