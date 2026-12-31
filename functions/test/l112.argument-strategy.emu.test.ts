import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { canonicalMatterMemberDocument } from "@/platform/d1/matterDocument"
import { docxPlainText } from "@/platform/d3/docxText"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"
import { adminAuth, adminDb } from "../src/admin"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { loadRecordSources } from "../src/d5/argumentStrategy/access"
import { HttpError } from "../src/http/errors"
import { ocrTextId } from "../src/p1/ocrCall"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi, ApiError } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

const PUBLIC_CITE = "cit-1"
const SECRET_CITE = "cit-secret"
const FORBIDDEN_CITE = "cit-forbidden"
const HASH = "ab".repeat(32)
const RECORD_TEXT = "The recorded filing date is outside limitation."

function citeDetail(id: string, citation: string, classification: CitationHit["classification"]): CitationDetail {
  return {
    id,
    citation,
    caseTitle: "Synthetic limitation",
    court: "Supreme Court",
    year: 2020,
    reporter: "SC",
    benchType: "division",
    isLandmark: false,
    isOverruled: false,
    classification,
    decisionDate: "2020-06-01",
    headnotes: "",
    fullText: "",
    summary: "Synthetic.",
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

const citationCorpus: CitationCorpus = {
  source: "public_corpus",
  async search(): Promise<CitationPage> {
    return { source: "public_corpus", items: [], nextCursor: null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    if (input.id === PUBLIC_CITE) return citeDetail(PUBLIC_CITE, "PLD 2020 SC 1", "public")
    if (input.id === SECRET_CITE) return citeDetail(SECRET_CITE, "PLD 2020 SC 2", "privileged")
    if (input.id === FORBIDDEN_CITE) throw new HttpError(403, "role_not_permitted")
    return null
  },
  async landmarks(): Promise<LandmarkPage> {
    return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  },
}

function asCall<T>(run: (call: never) => Promise<T>) {
  return (input: { token: string; data: Record<string, unknown>; headers?: Record<string, string> }) =>
    run(input as never)
}

const list = asCall(viaApi<Record<string, unknown>>("listStrategyInputs"))
const build = asCall(viaApi<Record<string, unknown>>("buildStrategy"))
const exportPlan = asCall(viaApi<Record<string, unknown>>("exportStrategy"))

const VERIFY = "[REQUIRES VERIFICATION]"

describe.skipIf(!EMULATORS)("L11.2 argument strategy (emulator)", () => {
  afterEach(() => {
    resetCitationCorpusForTests()
  })

  async function seed(opts: { setClassification?: string; matterClassification?: string; versionClassification?: string } = {}) {
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      if (process.env[key]) Reflect.deleteProperty(process.env, key)
    }
    setCitationCorpusForTests(citationCorpus)
    const firmId = uniq("st-firm")
    const matterId = uniq("st-matter")
    const setId = uniq("st-set")
    await adminDb().collection("firms").doc(firmId).set({ name: "Strategy firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic strategy matter",
      classification: opts.matterClassification ?? "confidential",
      status: "open",
    })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set(
        canonicalMatterMemberDocument({
          firmId,
          matterId,
          userId: partner.uid,
          addedBy: partner.uid,
          classification: opts.matterClassification ?? "confidential",
        })
      )
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${associate.uid}`)
      .set(
        canonicalMatterMemberDocument({
          firmId,
          matterId,
          userId: associate.uid,
          addedBy: partner.uid,
          classification: opts.matterClassification ?? "confidential",
        })
      )
    const classification = opts.setClassification ?? "confidential"
    const points = [
      {
        pointId: "p-strong",
        kind: "main",
        heading: "Limitation expired",
        body: "The recorded filing date is outside limitation.",
        statutoryBasis: null,
        authorities: [{ corpusId: "cit-1", citation: "PLD 2020 SC 1", locator: "p 4", treatment: "VERIFIED", treatmentAlert: false }],
        anticipatedJudicialResponse: null,
        status: "accepted",
        requiresVerification: true,
        linkedPointId: null,
      },
      {
        pointId: "p-weak",
        kind: "main",
        heading: "Bare assertion",
        body: "A contention with no authority.",
        statutoryBasis: null,
        authorities: [],
        anticipatedJudicialResponse: null,
        status: "suggested",
        requiresVerification: true,
        linkedPointId: null,
      },
      {
        pointId: "p-rejected",
        kind: "main",
        heading: "Rejected ground",
        body: "Must not appear.",
        statutoryBasis: null,
        authorities: [],
        anticipatedJudicialResponse: null,
        status: "rejected",
        requiresVerification: true,
        linkedPointId: null,
      },
      {
        pointId: "c-1",
        kind: "counter",
        heading: "Opposing limitation",
        body: "The other side says time was saved.",
        statutoryBasis: null,
        authorities: [],
        anticipatedJudicialResponse: null,
        status: "suggested",
        requiresVerification: true,
        linkedPointId: "p-weak",
      },
    ]
    await adminDb().collection("argument_sets").doc(setId).set({
      firmId,
      noteId: "note-1",
      matterIds: [matterId],
      proposition: "Synthetic strategy proposition",
      classification,
      maxCitationClassification: classification,
      currentVersion: 1,
      points,
      createdBy: partner.uid,
      updatedAt: Timestamp.now(),
    })
    await adminDb()
      .collection("argument_set_versions")
      .doc(`${setId}_1`)
      .set({
        firmId,
        setId,
        version: 1,
        classification: opts.versionClassification ?? classification,
        maxCitationClassification: opts.versionClassification ?? classification,
        proposition: "Synthetic strategy proposition",
        points,
      })
    return { firmId, matterId, setId, partner, associate, outsider }
  }

  it("lists visible sets and builds a deterministic plan that excludes rejected points", async () => {
    const s = await seed()
    const listed = await list({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.stored).toBe(false)
    const sets = listed.sets as Array<{ setId: string; classification: string }>
    expect(sets.some((row) => row.setId === s.setId)).toBe(true)
    expect(sets.find((row) => row.setId === s.setId)?.classification).toBe("confidential")
    const plan = await build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    expect(plan.stored).toBe(false)
    expect(plan.advisory).toBe(true)
    expect(plan.path).toBe("deterministic")
    expect((plan.opening as { pointId: string }).pointId).toBe("p-strong")
    expect(JSON.stringify(plan)).not.toContain("Rejected ground")
    expect(JSON.stringify(plan)).toContain(VERIFY)
    expect(JSON.stringify(plan)).not.toMatch(/\d+%/)
    const flanks = plan.flanks as Array<{ pointId: string; kinds: string[] }>
    expect(flanks.some((row) => row.pointId === "p-weak" && row.kinds.includes("unanswered_counter"))).toBe(true)
  })

  it("list omits a set whose current version label is above the caller clearance", async () => {
    const high = await seed({
      setClassification: "confidential",
      versionClassification: "privileged",
      matterClassification: "confidential",
    })
    const listed = await list({ token: high.associate.token, data: { firmId: high.firmId, matterId: high.matterId } })
    const sets = listed.sets as Array<{ setId: string }>
    expect(sets.map((row) => row.setId)).not.toContain(high.setId)
  })

  it("maps missing membership, cross-matter and above-clearance to 404", async () => {
    const s = await seed()
    await expect(build({ token: s.outsider.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const high = await seed({ setClassification: "privileged", matterClassification: "confidential" })
    await expect(
      build({ token: high.associate.token, data: { firmId: high.firmId, matterId: high.matterId, setId: high.setId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("denies when the current version label is missing or upgraded above clearance", async () => {
    const s = await seed({ versionClassification: "privileged", matterClassification: "confidential", setClassification: "confidential" })
    await expect(
      build({ token: s.associate.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ classification: "confidential" })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ classification: null })
    await expect(
      build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("unknown export format is 400", async () => {
    const s = await seed()
    await expect(
      exportPlan({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId, format: "txt" } })
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" })
  })

  it("exports PDF and DOCX with verification marks and Cache-Control no-store", async () => {
    const s = await seed()
    const pdf = await exportPlan({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId, format: "pdf" },
    })
    const pdfText = Buffer.from(String(pdf.bytesBase64), "base64").toString("utf8")
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true)
    expect(pdfText).toContain(VERIFY)
    expect(pdfText).toContain("Limitation expired")
    const docx = await exportPlan({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId, format: "docx" },
    })
    const docxBytes = Buffer.from(String(docx.bytesBase64), "base64")
    expect(docxBytes.subarray(0, 2).toString()).toBe("PK")
    const plain = docxPlainText(docxBytes)
    expect(plain).toContain(VERIFY)
    expect(plain).toContain("Limitation expired")
    const router = createRouter(ROUTES)
    const { res, out } = mockRes()
    const body = { matterId: s.matterId, setId: s.setId, format: "pdf" }
    await router(
      {
        method: "POST",
        path: "/api/d5/argument-strategy/exportStrategy",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${s.partner.token}`,
          "x-firm-id": s.firmId,
          "idempotency-key": randomUUID(),
          "x-forwarded-for": "198.51.100.51",
        },
        body,
        rawBody: Buffer.from(JSON.stringify(body)),
        ip: "127.0.0.1",
      } as never,
      res as never
    )
    expect(out.status).toBe(200)
    expect(String(out.headers["cache-control"] ?? out.headers["Cache-Control"]).toLowerCase()).toContain("no-store")
  })

  it("F09: rebuild replay after clearance drop or membership removal returns no plan text", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = { matterId: s.matterId, setId: s.setId }
      await router(
        {
          method: "POST",
          path: "/api/d5/argument-strategy/buildStrategy",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.52",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post(s.partner.token)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Limitation expired")
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "public" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const sign = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const loweredToken = ((await sign.json()) as { idToken: string }).idToken
    const lowered = await post(loweredToken)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("Limitation expired")
    expect(JSON.stringify(lowered.body)).not.toContain(s.matterId)
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "privileged-restricted" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const restore = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const restoredToken = ((await restore.json()) as { idToken: string }).idToken
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const revoked = await post(restoredToken)
    expect(revoked.status).toBe(404)
    expect((revoked.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(revoked.body)).not.toContain("Limitation expired")
  })

  it("F09: export replay after clearance drop or membership removal returns no file bytes", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = { matterId: s.matterId, setId: s.setId, format: "pdf" }
      await router(
        {
          method: "POST",
          path: "/api/d5/argument-strategy/exportStrategy",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.53",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post(s.partner.token)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("bytesBase64")
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "public" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const sign = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const loweredToken = ((await sign.json()) as { idToken: string }).idToken
    const lowered = await post(loweredToken)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("bytesBase64")
    expect(JSON.stringify(lowered.body)).not.toContain("Limitation expired")
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "privileged-restricted" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const restore = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const restoredToken = ((await restore.json()) as { idToken: string }).idToken
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const revoked = await post(restoredToken)
    expect(revoked.status).toBe(404)
    expect((revoked.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(revoked.body)).not.toContain("bytesBase64")
  })

  it("F09: replay after the current version label is upgraded returns 404", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async () => {
      const { res, out } = mockRes()
      const body = { matterId: s.matterId, setId: s.setId }
      await router(
        {
          method: "POST",
          path: "/api/d5/argument-strategy/buildStrategy",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${s.associate.token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.54",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post()
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Limitation expired")
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ classification: "privileged" })
    const replayed = await post()
    expect(replayed.status).toBe(404)
    expect((replayed.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(replayed.body)).not.toContain("Limitation expired")
    expect(JSON.stringify(replayed.body)).not.toContain(s.matterId)
  })

  it("fails the set when a stored corpusId is missing from the corpus", async () => {
    const s = await seed()
    const points = [
      {
        pointId: "p-strong",
        kind: "main",
        heading: "Limitation expired",
        body: "The recorded filing date is outside limitation.",
        statutoryBasis: null,
        authorities: [{ corpusId: "PLD 2099 SC 999", citation: "PLD 2099 SC 999", locator: "p 1", treatment: "VERIFIED", treatmentAlert: false }],
        anticipatedJudicialResponse: null,
        status: "accepted",
        requiresVerification: true,
        linkedPointId: null,
      },
    ]
    await adminDb().collection("argument_sets").doc(s.setId).update({ points })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ points })
    await expect(build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("fails the set when a stored citation is above the caller clearance", async () => {
    const s = await seed()
    const points = [
      {
        pointId: "p-strong",
        kind: "main",
        heading: "Limitation expired",
        body: "The recorded filing date is outside limitation.",
        statutoryBasis: null,
        authorities: [{ corpusId: SECRET_CITE, citation: "PLD 2020 SC 2", locator: "p 1", treatment: "VERIFIED", treatmentAlert: false }],
        anticipatedJudicialResponse: null,
        status: "accepted",
        requiresVerification: true,
        linkedPointId: null,
      },
    ]
    await adminDb().collection("argument_sets").doc(s.setId).update({ points, maxCitationClassification: "confidential" })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ points, maxCitationClassification: "confidential" })
    await expect(
      build({ token: s.associate.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("maps a corpus 403 to 404 and does not leak the citation", async () => {
    const s = await seed()
    const points = [
      {
        pointId: "p-strong",
        kind: "main",
        heading: "Limitation expired",
        body: "The recorded filing date is outside limitation.",
        statutoryBasis: null,
        authorities: [{ corpusId: FORBIDDEN_CITE, citation: "PLD 2020 SC 3", locator: "p 1", treatment: "VERIFIED", treatmentAlert: false }],
        anticipatedJudicialResponse: null,
        status: "accepted",
        requiresVerification: true,
        linkedPointId: null,
      },
    ]
    await adminDb().collection("argument_sets").doc(s.setId).update({ points })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ points })
    await expect(build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("drops an authority with an empty corpusId and does not score it", async () => {
    const s = await seed()
    const points = [
      {
        pointId: "p-empty",
        kind: "main",
        heading: "Empty authority row",
        body: "A contention whose stored authority has no corpus id.",
        statutoryBasis: null,
        authorities: [{ corpusId: "", citation: "PLD 2099 SC 999", locator: "p 1", treatment: "VERIFIED", treatmentAlert: false }],
        anticipatedJudicialResponse: null,
        status: "suggested",
        requiresVerification: true,
        linkedPointId: null,
      },
    ]
    await adminDb().collection("argument_sets").doc(s.setId).update({ points })
    await adminDb().collection("argument_set_versions").doc(`${s.setId}_1`).update({ points })
    await expect(build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })).resolves.toEqual(
      expect.objectContaining({
        opening: expect.objectContaining({
          pointId: "p-empty",
          authorities: [],
          explanation: expect.stringContaining("no listed authority"),
        }),
      })
    )
    const plan = await build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    expect(JSON.stringify(plan)).not.toContain("PLD 2099 SC 999")
  })

  it("selects a record source and scores linked record support", async () => {
    const s = await seed()
    const documentId = uniq("st-doc")
    await adminDb().collection("documents").doc(documentId).set({
      id: documentId,
      firmId: s.firmId,
      matterId: s.matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "confidential",
      mimeType: "application/pdf",
      storagePath: `memory://${s.firmId}/${documentId}`,
      isImmutable: true,
      byteSize: RECORD_TEXT.length,
      objectVersion: 1,
      uploadedBy: s.partner.uid,
      objectBytesStatus: "available",
    })
    await adminDb().collection("document_vault_meta").doc(documentId).set({
      firmId: s.firmId,
      matterId: s.matterId,
      classification: "confidential",
      title: "Synthetic plaint",
      filename: "plaint.pdf",
      labels: [],
    })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, documentId, HASH))
      .set({
        firmId: s.firmId,
        documentId,
        matterId: s.matterId,
        classification: "confidential",
        contentHash: HASH,
        text: RECORD_TEXT,
        truncated: false,
        provider: "local-ocr-stub",
        confidence: 1,
        lowConfidence: false,
        mimeType: "application/pdf",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const plan = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        setId: s.setId,
        recordSources: [{ kind: "document", id: documentId }],
      },
    })
    expect((plan.opening as { explanation: string }).explanation).toContain("linked record support")
    await expect(
      build({
        token: s.partner.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          setId: s.setId,
          recordSources: [{ kind: "document", id: "missing-doc" }],
        },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const otherMatterId = uniq("st-other")
    const otherDocId = uniq("st-other-doc")
    await adminDb().collection("matters").doc(otherMatterId).set({
      firmId: s.firmId,
      title: "Other synthetic matter",
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("documents").doc(otherDocId).set({
      id: otherDocId,
      firmId: s.firmId,
      matterId: otherMatterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "confidential",
      mimeType: "application/pdf",
      storagePath: `memory://${s.firmId}/${otherDocId}`,
      isImmutable: true,
      byteSize: RECORD_TEXT.length,
      objectVersion: 1,
      uploadedBy: s.partner.uid,
      objectBytesStatus: "available",
    })
    await expect(
      build({
        token: s.partner.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          setId: s.setId,
          recordSources: [{ kind: "document", id: otherDocId }],
        },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const accounts = await mintIdToken({ firmId: s.firmId, role: "accounts", clearanceLevel: "confidential" })
    await expect(
      loadRecordSources(
        { uid: accounts.uid, firmId: s.firmId, role: "accounts", clearanceLevel: "confidential" },
        s.matterId,
        [{ kind: "document", id: documentId, confirmedPage: null, transcription: null }]
      )
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("denies membership when active is present and not boolean true", async () => {
    const s = await seed()
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).update({ active: "yes" })
    await expect(build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })).rejects.toBeInstanceOf(
      ApiError
    )
    try {
      await build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, setId: s.setId } })
    } catch (err) {
      expect((err as ApiError).status).toBe(404)
      expect((err as ApiError).code).toBe("not_found")
    }
  })
})
