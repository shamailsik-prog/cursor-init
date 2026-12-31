import { randomUUID } from "node:crypto"
import { describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminAuth, adminDb } from "../src/admin"
import { HttpError } from "../src/http/errors"
import { withIdempotency } from "../src/http/idempotency"
import { checkPermission } from "../src/p5/permission"
import { ocrTextId } from "../src/p1/ocrCall"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const getMatter = viaApi<Record<string, unknown>>("getMatter")
const getOcrText = viaApi<Record<string, unknown>>("getOcrText")
const createDraft = viaApi<Record<string, unknown>>("createDraft")
const reviewContract = viaApi<Record<string, unknown>>("reviewContract")
const createResearchNote = viaApi<Record<string, unknown>>("createResearchNote")
const buildMatterIndex = viaApi<Record<string, unknown>>("buildMatterIndex")

const HASH = "ab".repeat(32)
const OCR_TEXT = "Synthetic plaint 2099 for membership hardening."
const DRAFT_BODY = "IN THE HIGH COURT. The petitioner submits as follows.\nThe respondents have failed to act."
const CONTRACT = "THIS AGREEMENT is made BETWEEN Alpha (Pvt) Ltd AND Beta Traders.\nConsultant shall indemnify the Client."

async function seedFirmMatter(role = "partner") {
  const firmId = uniq("firm")
  const matterId = uniq("matter")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", rateLimits: { general: 1000 } })
  const member = await mintIdToken({ firmId, role, clearanceLevel: "privileged-restricted" })
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({
      firmId,
      classification: "internal",
      title: "Recovery suit",
      stage: "pre_filing",
      status: "live",
      createdAt: Timestamp.now(),
      matterNo: "NHS/2099/0001",
      clientId: "client-synth",
    })
  await adminDb().collection("matter_members").doc(`${matterId}_${member.uid}`).set({
    firmId,
    matterId,
    userId: member.uid,
    classification: "internal",
  })
  return { firmId, matterId, member }
}

async function setMemberActive(matterId: string, uid: string, active: unknown) {
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).update({ active })
}

async function tokenAfterRoleDrop(
  uid: string,
  email: string,
  claims: { firmId: string; role: string; clearanceLevel: string }
): Promise<string> {
  await adminDb().collection("users").doc(uid).update({ role: claims.role, clearanceLevel: claims.clearanceLevel })
  await adminAuth().setCustomUserClaims(uid, claims)
  const res = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "emulator-pass-123", returnSecureToken: true }),
    }
  )
  if (!res.ok) throw new Error(`emulator sign-in failed: ${res.status} ${await res.text()}`)
  return ((await res.json()) as { idToken: string }).idToken
}

describe.skipIf(!EMULATORS)("shared membership active rule (emulator)", () => {
  it("checkPermission allows a canonical row with no active field and denies false, yes and null as not-member", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const caller = { uid: member.uid, firmId, role: "partner" as const, clearanceLevel: "privileged-restricted" as const }
    await expect(checkPermission(caller, "matter.read", matterId)).resolves.toEqual({ allow: true, reason: "ok" })
    for (const active of [false, "yes", null] as const) {
      await setMemberActive(matterId, member.uid, active)
      await expect(checkPermission(caller, "matter.read", matterId)).resolves.toEqual({ allow: false, reason: "not-member" })
    }
  })

  it("D1 getMatter: canonical membership with no active field is 200; false, yes and null match a missing row", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const read = await getMatter({ token: member.token, data: { firmId, matterId } } as never)
    expect(read.matterId).toBe(matterId)
    for (const active of [false, "yes", null] as const) {
      await setMemberActive(matterId, member.uid, active)
      const err = await apiErrorOf(getMatter({ token: member.token, data: { firmId, matterId } } as never))
      expect(err).toBeInstanceOf(ApiError)
      expect({ status: err.status, code: err.code }).toEqual({ status: 403, code: "not_member" })
    }
  })

  it("OCR getOcrText: canonical membership with no active field is 200; false, yes and null are 404", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const documentId = uniq("doc")
    await adminDb().collection("documents").doc(documentId).set({
      id: documentId,
      firmId,
      matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `memory://${firmId}/${documentId}`,
      isImmutable: true,
      byteSize: OCR_TEXT.length,
      mimeType: "text/plain",
      objectVersion: 1,
      uploadedBy: member.uid,
      objectBytesStatus: "available",
    })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(firmId, documentId, HASH))
      .set({
        firmId,
        documentId,
        matterId,
        classification: "internal",
        contentHash: HASH,
        text: OCR_TEXT,
        truncated: false,
        provider: "local-ocr-stub",
        confidence: 1,
        lowConfidence: false,
        mimeType: "text/plain",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const ok = await getOcrText({ token: member.token, data: { firmId, documentId } } as never)
    expect(ok.text).toBe(OCR_TEXT)
    for (const active of [false, "yes", null] as const) {
      await setMemberActive(matterId, member.uid, active)
      const err = await apiErrorOf(getOcrText({ token: member.token, data: { firmId, documentId } } as never))
      expect(err).toBeInstanceOf(ApiError)
      expect({ status: err.status, code: err.code }).toEqual({ status: 404, code: "not_found" })
    }
  })

  it("P5-gated createDraft: canonical membership with no active field is 200; inactive membership is refused", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const created = await createDraft({
      token: member.token,
      data: {
        firmId,
        matterId,
        documentTypeId: "constitutional_petition_199",
        title: "Petition against the impugned order",
        body: DRAFT_BODY,
      },
    } as never)
    expect(created.matterId).toBe(matterId)
    await setMemberActive(matterId, member.uid, false)
    const err = await apiErrorOf(
      createDraft({
        token: member.token,
        data: {
          firmId,
          matterId,
          documentTypeId: "constitutional_petition_199",
          title: "Second petition",
          body: DRAFT_BODY,
        },
      } as never)
    )
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(403)
    expect(err.code).toBe("not_member")
  })
})

describe.skipIf(!EMULATORS)("shared replay revalidation (emulator)", () => {
  it("reviewContract replay after a role drop to intern is 404 with no matterId or classification", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const key = randomUUID()
    const payload = { firmId, matterId, title: "Replay review", text: CONTRACT }
    const first = await reviewContract({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(first.matterId).toBe(matterId)
    const replay = await reviewContract({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(replay.reviewId).toBe(first.reviewId)
    expect(replay.reused).toBe(true)

    const internToken = await tokenAfterRoleDrop(member.uid, member.email, {
      firmId,
      role: "intern",
      clearanceLevel: "privileged-restricted",
    })
    const denied = await apiErrorOf(
      reviewContract({ token: internToken, data: payload, headers: { "idempotency-key": key } } as never)
    )
    expect(denied).toBeInstanceOf(ApiError)
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
    expect(JSON.stringify(denied)).not.toContain(matterId)
    expect(JSON.stringify(denied)).not.toContain("internal")
  })

  it("reviewContract replay after active:false is 404 with no stored body", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const key = randomUUID()
    const payload = { firmId, matterId, title: "Inactive replay", text: CONTRACT }
    const first = await reviewContract({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    const replay = await reviewContract({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(replay.reviewId).toBe(first.reviewId)
    await setMemberActive(matterId, member.uid, false)
    const denied = await apiErrorOf(
      reviewContract({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
    expect(JSON.stringify(denied)).not.toContain(String(first.sourceText ?? CONTRACT))
    expect(JSON.stringify(denied)).not.toContain(matterId)
  })

  it("createResearchNote replay after intern drop is 404", async () => {
    const { firmId, matterId, member } = await seedFirmMatter("associate")
    const key = randomUUID()
    const payload = { firmId, matterId, proposition: "Whether synthetic bail applies on these facts?" }
    const first = await createResearchNote({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(first.noteId).toBeTruthy()
    const replay = await createResearchNote({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(replay.noteId).toBe(first.noteId)
    const internToken = await tokenAfterRoleDrop(member.uid, member.email, {
      firmId,
      role: "intern",
      clearanceLevel: "privileged-restricted",
    })
    const denied = await apiErrorOf(
      createResearchNote({ token: internToken, data: payload, headers: { "idempotency-key": key } } as never)
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
  })

  it("buildMatterIndex replay after active:false is 404", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const documentId = uniq("doc")
    await adminDb().collection("documents").doc(documentId).set({
      id: documentId,
      firmId,
      matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `memory://${firmId}/${documentId}`,
      isImmutable: true,
      byteSize: OCR_TEXT.length,
      mimeType: "application/pdf",
      objectVersion: 1,
      uploadedBy: member.uid,
      objectBytesStatus: "available",
    })
    await adminDb().collection("document_vault_meta").doc(documentId).set({
      firmId,
      matterId,
      classification: "internal",
      title: "Plaint scan",
      filename: "plaint.pdf",
      labels: [],
    })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(firmId, documentId, HASH))
      .set({
        firmId,
        documentId,
        matterId,
        classification: "internal",
        contentHash: HASH,
        text: OCR_TEXT,
        truncated: false,
        provider: "local-ocr-stub",
        confidence: 1,
        lowConfidence: false,
        mimeType: "application/pdf",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const key = randomUUID()
    const payload = {
      firmId,
      matterId,
      items: [{ kind: "document", id: documentId, pageCount: 1, confirmed: true }],
    }
    const first = await buildMatterIndex({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    expect(first).toBeTruthy()
    await setMemberActive(matterId, member.uid, false)
    const denied = await apiErrorOf(
      buildMatterIndex({ token: member.token, data: payload, headers: { "idempotency-key": key } } as never)
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
  })

  it("replayAccess itself refuses active:false even when the route action is not a table action", async () => {
    const { firmId, matterId, member } = await seedFirmMatter()
    const key = randomUUID()
    const scope = {
      firmId,
      uid: member.uid,
      route: "POST /api/test/replay-active",
      key,
      body: { matterId },
      now: Date.now(),
      revalidateReplay: true,
      clearanceLevel: "privileged-restricted" as const,
      replayCaller: { uid: member.uid, firmId, role: "partner" as const, clearanceLevel: "privileged-restricted" as const },
      replayAction: "ocr.get",
    }
    const first = await withIdempotency(scope, async () => ({
      status: 200,
      body: { matterId, classification: "internal", text: "stored replay body" },
    }))
    expect(first.status).toBe(200)
    const replay = await withIdempotency(scope, async () => ({ status: 500, body: { error: { code: "should_not_run" } } }))
    expect(replay.body).toMatchObject({ matterId, reused: true })
    await setMemberActive(matterId, member.uid, false)
    await expect(
      withIdempotency(scope, async () => ({ status: 500, body: { error: { code: "should_not_run" } } }))
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      withIdempotency(scope, async () => ({ status: 500, body: { error: { code: "should_not_run" } } }))
    ).rejects.toBeInstanceOf(HttpError)
  })
})
