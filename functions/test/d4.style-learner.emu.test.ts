import { createHash, randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { styleProfileDocId } from "../src/d4/styleLearner/ids"
import { createRouter, ROUTES } from "../src/http/router"
import { apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

type Profile = {
  profileId: string
  classification: string
  status: string
  version: number
  sourceDraftCount: number
  partnerRating: number | null
  features: { headingOrder: string[]; lengths: { paragraphCount: number } }
}

const ingestApi = viaApi<Profile>("ingestStyleCorpus")
const getApi = viaApi<Profile>("getStyleProfile")
const feedbackApi = viaApi<{ feedback: { feedbackId: string }; profile: Profile }>("recordDraftFeedback")

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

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

type Member = { uid: string; token: string; email: string }
type Firm = { firmId: string; matterId: string; partner: Member; associate: Member }

async function tokenAfterClearanceDrop(uid: string, email: string, claims: Record<string, unknown>): Promise<string> {
  await adminDb().collection("users").doc(uid).update({ clearanceLevel: claims.clearanceLevel })
  await adminAuth().setCustomUserClaims(uid, claims)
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

async function newFirm(): Promise<Firm> {
  const firmId = uniq("style-firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "Style", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  const matterId = uniq("style-matter")
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, classification: "confidential", title: "Synthetic style 2099", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
  const partnerMint = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const associateMint = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const partner = { ...partnerMint, email: partnerMint.email }
  const associate = { ...associateMint, email: associateMint.email }
  for (const m of [partner, associate]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({ firmId, matterId, userId: m.uid, classification: "confidential" })
  }
  return { firmId, matterId, partner, associate }
}

async function seedApprovedDraft(f: Firm, body: string, classification = "confidential"): Promise<string> {
  const draftId = uniq("draft")
  const version = 1
  await adminDb()
    .collection("drafts")
    .doc(draftId)
    .set({
      firmId: f.firmId,
      matterId: f.matterId,
      documentTypeId: "bail_application",
      title: "Synthetic approved",
      classification,
      status: "approved",
      currentVersion: version,
      currentBodySha256: sha(body),
      locked: true,
      approvedVersion: version,
      approvedBodySha256: sha(body),
      approvedBy: f.partner.uid,
      approvedAt: Timestamp.now(),
      createdBy: f.partner.uid,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  await adminDb()
    .collection("draft_versions")
    .doc(`${draftId}_${version}`)
    .set({
      firmId: f.firmId,
      draftId,
      matterId: f.matterId,
      version,
      body,
      bodySha256: sha(body),
      kind: "autosave",
      createdBy: f.partner.uid,
      createdAt: Timestamp.now(),
      classification,
    })
  return draftId
}

describe.skipIf(!EMULATORS)("Module 15 style learner", () => {
  afterEach(async () => {
    // keep emulator data per test project slice
  })

  it("ingests approved drafts and returns aggregate profile features", async () => {
    const f = await newFirm()
    const body = `1. FACTS\nSynthetic paragraph one.\n\n2. GROUNDS\n(a) That relief is merited.\n\nPrayer as sought.`
    const draftId = await seedApprovedDraft(f, body)
    const profileId = styleProfileDocId(f.firmId, "firm", null)
    const out = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    expect(out.profileId).toBe(profileId)
    expect(out.classification).toBe("confidential")
    expect(out.sourceDraftCount).toBe(1)
    expect(out.features.headingOrder).toContain("facts")
    expect(out.features.lengths.paragraphCount).toBeGreaterThan(0)
  })

  it("getStyleProfile returns 404 above caller clearance", async () => {
    const f = await newFirm()
    const draftId = await seedApprovedDraft(f, "1. FACTS\nPrivileged line.", "privileged")
    await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const err = await apiErrorOf(getApi({ token: f.associate.token, data: { firmId: f.firmId, scope: "firm" } } as never))
    expect(err.status).toBe(404)
    expect(err.code).toBe("not_found")
  })

  it("recordDraftFeedback lets a partner approve the profile", async () => {
    const f = await newFirm()
    const draftId = await seedApprovedDraft(f, "1. INTRO\nBody.\n\nRespectfully submitted.")
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const result = await feedbackApi({
      token: f.partner.token,
      data: {
        firmId: f.firmId,
        draftId,
        profileId: ingested.profileId,
        rating: 5,
        approveProfile: true,
        preferClosingSlot: "respectful_submitted",
      },
    } as never)
    expect(result.profile.status).toBe("approved")
    expect(result.profile.partnerRating).toBe(5)
    expect(result.feedback.feedbackId).toContain(ingested.profileId)
  })

  it("rejects draft that is not approved", async () => {
    const f = await newFirm()
    const draftId = uniq("draft-draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId: f.firmId,
        matterId: f.matterId,
        documentTypeId: "bail_application",
        title: "Draft only",
        classification: "internal",
        status: "draft",
        currentVersion: 1,
        currentBodySha256: sha("x"),
        locked: false,
        createdBy: f.partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const err = await apiErrorOf(ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(err.status).toBe(400)
    expect(err.code).toBe("draft_not_approved")
  })

  it("ingestStyleCorpus replay after clearance drop returns 404 without profile body", async () => {
    const f = await newFirm()
    const draftId = await seedApprovedDraft(f, "1. FACTS\nLine.", "privileged-restricted")
    const key = randomUUID()
    const payload = { firmId: f.firmId, draftIds: [draftId], scope: "firm" }
    const first = await call(f.partner.token, f.firmId, "POST", "/api/d4/style/ingestStyleCorpus", payload, key)
    expect(first.status).toBe(200)
    const lowered = await tokenAfterClearanceDrop(f.partner.uid, f.partner.email, {
      firmId: f.firmId,
      role: "partner",
      clearanceLevel: "confidential",
    })
    const replay = await call(lowered, f.firmId, "POST", "/api/d4/style/ingestStyleCorpus", payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    expect((replay.body as { features?: unknown }).features).toBeUndefined()
  })

  it("ingestStyleCorpus replay after matter membership revoke returns 404 without profile body", async () => {
    const f = await newFirm()
    const draftId = await seedApprovedDraft(f, "1. FACTS\nLine.")
    const key = randomUUID()
    const payload = { firmId: f.firmId, draftIds: [draftId], scope: "firm" }
    const first = await call(f.partner.token, f.firmId, "POST", "/api/d4/style/ingestStyleCorpus", payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${f.matterId}_${f.partner.uid}`).delete()
    const replay = await call(f.partner.token, f.firmId, "POST", "/api/d4/style/ingestStyleCorpus", payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    expect((replay.body as { features?: unknown }).features).toBeUndefined()
  })

  it("recordDraftFeedback membership revoke replay returns 404 without content", async () => {
    const f = await newFirm()
    const body = "1. FACTS\nBody line."
    const draftId = await seedApprovedDraft(f, body)
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const key = randomUUID()
    const payload = {
      firmId: f.firmId,
      draftId,
      profileId: ingested.profileId,
      rating: 4,
      preferClosingSlot: "neutral",
    }
    const first = await call(f.partner.token, f.firmId, "POST", "/api/d4/style/recordDraftFeedback", payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${f.matterId}_${f.partner.uid}`).delete()
    const replay = await call(f.partner.token, f.firmId, "POST", "/api/d4/style/recordDraftFeedback", payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    expect((replay.body as { profile?: unknown }).profile).toBeUndefined()
  })
})