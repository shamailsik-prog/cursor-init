/**
 * L11.1 draft critique routes. Synthetic data only. No provider keys.
 */
import { createHash, randomUUID } from "node:crypto"
import { crc32 } from "node:zlib"
import { Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { createRouter, ROUTES } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

function storedDocx(text: string): Buffer {
  const xml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    "utf8"
  )
  const name = Buffer.from("word/document.xml", "utf8")
  const crc = crc32(xml) >>> 0
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(xml.length, 18)
  local.writeUInt32LE(xml.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(xml.length, 20)
  central.writeUInt32LE(xml.length, 24)
  central.writeUInt16LE(name.length, 28)
  const localPart = Buffer.concat([local, name, xml])
  const centralPart = Buffer.concat([central, name])
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralPart.length, 12)
  eocd.writeUInt32LE(localPart.length, 16)
  return Buffer.concat([localPart, centralPart, eocd])
}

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
  return out
}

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

type Member = { uid: string; token: string; email: string }

async function seed() {
  const firmId = uniq("l111-firm")
  const otherFirm = uniq("l111-other")
  const matterId = uniq("l111-matter")
  await adminDb().collection("firms").doc(firmId).set({ name: "Critique firm", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  await adminDb().collection("firms").doc(otherFirm).set({ name: "Other firm", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    title: "Synthetic critique matter",
    classification: "confidential",
    status: "open",
  })
  const partnerMint = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const associateMint = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const clerkMint = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
  const internMint = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
  const outsiderMint = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const foreignMint = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
  const partner: Member = partnerMint
  const associate: Member = associateMint
  for (const m of [partnerMint, associateMint, clerkMint, internMint]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({
      firmId,
      matterId,
      userId: m.uid,
      active: true,
    })
  }
  const draftId = uniq("l111-draft")
  const body = "That the applicant was arrested on 01.02.2024 under Annexure A."
  await adminDb().collection("drafts").doc(draftId).set({
    firmId,
    matterId,
    documentTypeId: "constitutional_petition_199",
    title: "Synthetic petition",
    classification: "confidential",
    status: "draft",
    currentVersion: 1,
    currentBodySha256: sha(body),
    locked: false,
    createdBy: partner.uid,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  })
  await adminDb().collection("draft_versions").doc(`${draftId}_1`).set({
    firmId,
    draftId,
    matterId,
    version: 1,
    body,
    bodySha256: sha(body),
    createdBy: partner.uid,
    createdAt: Timestamp.now(),
    classification: "confidential",
  })
  return { firmId, otherFirm, matterId, partner, associate, clerk: clerkMint, intern: internMint, outsider: outsiderMint, foreign: foreignMint, draftId, body }
}

describe.skipIf(!EMULATORS)("L11.1 draft critique routes", () => {
  it("reviews pasted text, returns exact critique fields, and leaves no draft write", async () => {
    const s = await seed()
    const text = "That the petitioner seeks relief.\n\nThat the petitioner seeks relief."
    const out = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text,
    })
    expect(out.status).toBe(200)
    expect(out.headers["cache-control"]).toBe("no-store")
    const body = out.body as Record<string, unknown>
    expect(body.matterId).toBe(s.matterId)
    expect(body.kind).toBe("paste")
    expect(body.classification).toBe("confidential")
    expect(body.sourceText).toBe(text)
    expect(body.appliedBody).toBe(text)
    expect(body.advisory).toContain("Advisory only")
    expect(Array.isArray(body.gaps)).toBe(true)
    expect((body.gaps as unknown[]).length).toBeGreaterThan(0)
    expect((body.readiness as { verdict: string }).verdict).toBe("not_ready")
    const drafts = await adminDb().collection("drafts").where("firmId", "==", s.firmId).get()
    expect(drafts.size).toBe(1)
    expect(drafts.docs[0]?.data().currentVersion).toBe(1)
  })

  it("reviews a saved draft and 404s a cross-firm or above-clearance read", async () => {
    const s = await seed()
    const reviewed = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
    })
    expect(reviewed.status).toBe(200)
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    expect((reviewed.body as { contentions: Array<{ mark: string; reason: string }> }).contentions[0]?.mark).toBe("supported")
    expect((reviewed.body as { contentions: Array<{ reason: string }> }).contentions[0]?.reason).toContain("Supported means")
    expect((reviewed.body as { contentions: Array<{ reason: string }> }).contentions[0]?.reason).toContain("[REQUIRES VERIFICATION]")
    const got = await call(s.associate.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(got.status).toBe(200)
    expect((got.body as { critiqueId: string }).critiqueId).toBe(critiqueId)
    const foreign = await call(s.foreign.token, s.otherFirm, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(foreign.status).toBe(404)
    expect((foreign.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    const clerk = await call(s.clerk.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(clerk.status).toBe(404)
    const intern = await call(s.intern.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(intern.status).toBe(404)
    const outsider = await call(s.outsider.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(outsider.status).toBe(404)
  })

  it("accepts a suggestion onto a separate copy and rejects apply after the draft version changes", async () => {
    const s = await seed()
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(reviewed.status).toBe(200)
    const critique = reviewed.body as { critiqueId: string; suggestions: Array<{ suggestionId: string; text: string }>; sourceText: string }
    const suggestionId = critique.suggestions[0]?.suggestionId
    expect(suggestionId).toBe("suggestion-1")
    const accepted = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/resolveCritiqueSuggestion", {
      critiqueId: critique.critiqueId,
      suggestionId,
      decision: "accept",
    })
    expect(accepted.status).toBe(200)
    expect((accepted.body as { appliedBody: string }).appliedBody).toContain(critique.suggestions[0]!.text)
    expect((accepted.body as { sourceText: string }).sourceText).toBe(s.body)
    const draft = await adminDb().collection("drafts").doc(s.draftId).get()
    expect(draft.data()?.currentVersion).toBe(1)
    const version = await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).get()
    expect(version.data()?.body).toBe(s.body)
    await adminDb().collection("draft_versions").doc(`${s.draftId}_2`).set({
      firmId: s.firmId,
      draftId: s.draftId,
      matterId: s.matterId,
      version: 2,
      body: s.body,
      classification: "confidential",
    })
    await adminDb().collection("drafts").doc(s.draftId).update({ currentVersion: 2 })
    const blocked = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/resolveCritiqueSuggestion", {
      critiqueId: critique.critiqueId,
      suggestionId: critique.suggestions[1]?.suggestionId ?? "suggestion-2",
      decision: "accept",
    })
    expect(blocked.status).toBe(409)
    expect((blocked.body as { error?: { code?: string } }).error?.code).toBe("draft_version_changed")
  })

  it("lists inputs with effective labels and exports a downloadable copy", async () => {
    const s = await seed()
    const listed = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/listCritiqueInputs", {
      matterId: s.matterId,
      limit: "20",
    })
    expect(listed.status).toBe(200)
    const inputs = listed.body as { drafts: Array<{ draftId: string; classification: string }>; documentTypes: Array<{ id: string }> }
    expect(inputs.drafts.some((row) => row.draftId === s.draftId && row.classification === "confidential")).toBe(true)
    expect(inputs.documentTypes.some((row) => row.id === "constitutional_petition_199")).toBe(true)
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the applicant was arrested on 01.02.2024 under Annexure A.",
    })
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    const exported = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/exportCritique", {
      critiqueId,
      format: "docx",
    })
    expect(exported.status).toBe(200)
    expect((exported.body as { filename: string }).filename).toBe(`draft-critique-${critiqueId}.docx`)
    expect((exported.body as { bytesBase64: string }).bytesBase64.length).toBeGreaterThan(20)
    expect((exported.body as { verificationBanner: string }).verificationBanner).toContain("Advisory only")
  })

  it("F09: reviewDraft replay is redacted, then 404 after clearance drop or membership removal", async () => {
    const s = await seed()
    const key = randomUUID()
    const payload = {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the petitioner cites a synthetic hearing date of 01.02.2024.",
    }
    const first = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("01.02.2024")
    const replay = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true, matterId: s.matterId, classification: "confidential" })
    expect(JSON.stringify(replay.body)).not.toContain("01.02.2024")
    const lowered = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const deniedClearance = await call(lowered, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(deniedClearance.status).toBe(404)
    expect((deniedClearance.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(deniedClearance.body)).not.toContain("01.02.2024")
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "privileged-restricted" })
    const restored = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const deniedMember = await call(restored, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(deniedMember.status).toBe(404)
    expect(JSON.stringify(deniedMember.body)).not.toContain("01.02.2024")
  })

  it("F09: reviewDraft replay 404s after the live matter label is raised", async () => {
    const s = await seed()
    const key = randomUUID()
    const payload = {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the petitioner cites a synthetic hearing date of 02.03.2024.",
    }
    const first = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    const replay = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(replay.status).toBe(404)
    expect(JSON.stringify(replay.body)).not.toContain("02.03.2024")
  })

  it("hides a critique after the live draft label is raised", async () => {
    const s = await seed()
    const reviewed = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(reviewed.status).toBe(200)
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    await adminDb().collection("drafts").doc(s.draftId).update({ classification: "privileged" })
    const hidden = await call(s.associate.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(hidden.status).toBe(404)
    const partner = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(partner.status).toBe(200)
    expect((partner.body as { classification: string }).classification).toBe("privileged")
  })

  it("404s get after membership is set inactive", async () => {
    const s = await seed()
    const reviewed = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(reviewed.status).toBe(200)
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: false })
    const hidden = await call(s.associate.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(hidden.status).toBe(404)
    expect((hidden.body as { error?: { code?: string } }).error?.code).toBe("not_found")
  })

  it("404s an intern on an internal matter and rejects an unknown export format", async () => {
    const s = await seed()
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "internal" })
    await adminDb().collection("drafts").doc(s.draftId).update({ classification: "internal" })
    await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).update({ classification: "internal" })
    await adminDb().collection("users").doc(s.intern.uid).update({ clearanceLevel: "internal" })
    const internReview = await call(s.intern.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "internal",
      text: "That the applicant was arrested on 01.02.2024 under Annexure A.",
    })
    expect(internReview.status).toBe(404)
    expect((internReview.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "internal",
      text: "That the applicant was arrested on 01.02.2024 under Annexure A.",
    })
    expect(reviewed.status).toBe(200)
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    const badFormat = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/exportCritique", {
      critiqueId,
      format: "txt",
    })
    expect(badFormat.status).toBe(400)
    expect((badFormat.body as { error?: { code?: string } }).error?.code).toBe("invalid_format")
  })

  it("404s a paste labelled above the caller clearance", async () => {
    const s = await seed()
    const denied = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "privileged",
      text: "That the applicant was arrested on 01.02.2024 under Annexure A.",
    })
    expect(denied.status).toBe(404)
    expect((denied.body as { error?: { code?: string } }).error?.code).toBe("not_found")
  })

  it("404s a critique whose stored firm or live draft firm does not match the caller", async () => {
    const s = await seed()
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(reviewed.status).toBe(200)
    const critiqueId = (reviewed.body as { critiqueId: string }).critiqueId
    await adminDb().collection("draft_critiques").doc(critiqueId).update({ firmId: s.otherFirm })
    const foreignCritique = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(foreignCritique.status).toBe(404)
    await adminDb().collection("draft_critiques").doc(critiqueId).update({ firmId: s.firmId })
    await adminDb().collection("drafts").doc(s.draftId).update({ firmId: s.otherFirm })
    const foreignDraft = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    expect(foreignDraft.status).toBe(404)
  })

  it("404s when the current version label is stricter than the draft header, or the version is unlabelled", async () => {
    const s = await seed()
    await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).update({ classification: "privileged" })
    const strict = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(strict.status).toBe(404)
    const partner = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    })
    expect(partner.status).toBe(200)
    expect((partner.body as { classification: string }).classification).toBe("privileged")
    await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).update({ classification: null })
    const unlabelled = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", {
      critiqueId: (partner.body as { critiqueId: string }).critiqueId,
    })
    expect(unlabelled.status).toBe(404)
  })

  it("F09: reviewDraft replay 404s after a role drop, inactive membership, or a draft or version label upgrade", async () => {
    const s = await seed()
    const key = randomUUID()
    const payload = {
      kind: "draft",
      draftId: s.draftId,
      documentTypeId: "constitutional_petition_199",
    }
    const first = await call(s.associate.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("01.02.2024")

    await adminDb().collection("users").doc(s.associate.uid).update({ role: "intern" })
    const internToken = await tokenAfterClearanceDrop(s.associate.uid, s.associate.email, {
      firmId: s.firmId,
      role: "intern",
      clearanceLevel: "confidential",
    })
    const roleDrop = await call(internToken, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(roleDrop.status).toBe(404)
    expect(JSON.stringify(roleDrop.body)).not.toContain("01.02.2024")
    const freshRole = await call(internToken, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload)
    expect(freshRole.status).toBe(404)

    await adminDb().collection("users").doc(s.associate.uid).update({ role: "associate", clearanceLevel: "confidential" })
    const restored = await tokenAfterClearanceDrop(s.associate.uid, s.associate.email, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "confidential",
    })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: false })
    const inactive = await call(restored, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(inactive.status).toBe(404)
    expect(JSON.stringify(inactive.body)).not.toContain("01.02.2024")

    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: true })
    await adminDb().collection("drafts").doc(s.draftId).update({ classification: "privileged" })
    const draftUpgrade = await call(restored, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(draftUpgrade.status).toBe(404)
    expect(JSON.stringify(draftUpgrade.body)).not.toContain("01.02.2024")

    await adminDb().collection("drafts").doc(s.draftId).update({ classification: "confidential" })
    await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).update({ classification: "privileged" })
    const versionUpgrade = await call(restored, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", payload, key)
    expect(versionUpgrade.status).toBe(404)
    expect(JSON.stringify(versionUpgrade.body)).not.toContain("01.02.2024")
  })

  it("rejects unknown kind, URL fields, and unknown document types", async () => {
    const s = await seed()
    const badKind = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "url",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the petitioner seeks relief.",
    })
    expect(badKind.status).toBe(400)
    const fetched = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the petitioner seeks relief.",
      url: "https://example.test/draft",
    })
    expect(fetched.status).toBe(400)
    const unknown = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "not_a_real_type",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the petitioner seeks relief.",
    })
    expect(unknown.status).toBe(400)
    expect((unknown.body as { error?: { code?: string } }).error?.code).toBe("unknown_document_type")
  })

  it("lists a matter critique even when other matters fill the firm query window", async () => {
    const s = await seed()
    const otherMatter = uniq("l111-other-matter")
    const batch = adminDb().batch()
    for (let i = 0; i < 81; i += 1) {
      const id = `aaa-other-${String(i).padStart(3, "0")}`
      batch.set(adminDb().collection("draft_critiques").doc(id), {
        firmId: s.firmId,
        matterId: otherMatter,
        kind: "paste",
        classification: "confidential",
        documentTypeId: "constitutional_petition_199",
        readiness: { verdict: "not_ready" },
      })
    }
    const keepId = "zzz-keep-critique"
    batch.set(adminDb().collection("draft_critiques").doc(keepId), {
      firmId: s.firmId,
      matterId: s.matterId,
      kind: "paste",
      classification: "confidential",
      documentTypeId: "constitutional_petition_199",
      readiness: { verdict: "needs_work" },
    })
    await batch.commit()
    const listed = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/listCritiqueInputs", {
      matterId: s.matterId,
      limit: "20",
    })
    expect(listed.status).toBe(200)
    const critiques = (listed.body as { critiques: Array<{ critiqueId: string; readiness: string }> }).critiques
    expect(critiques.some((row) => row.critiqueId === keepId && row.readiness === "needs_work")).toBe(true)
  })

  it("keeps both concurrent suggestion accepts on the downloadable copy", async () => {
    const s = await seed()
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "paste",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      text: "That the applicant was arrested on 01.02.2024 under Annexure A.",
    })
    expect(reviewed.status).toBe(200)
    const critique = reviewed.body as { critiqueId: string; suggestions: Array<{ suggestionId: string; text: string }> }
    expect(critique.suggestions.length).toBeGreaterThan(1)
    const first = critique.suggestions[0]!
    const second = critique.suggestions[1]!
    const [a, b] = await Promise.all([
      call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/resolveCritiqueSuggestion", {
        critiqueId: critique.critiqueId,
        suggestionId: first.suggestionId,
        decision: "accept",
      }),
      call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/resolveCritiqueSuggestion", {
        critiqueId: critique.critiqueId,
        suggestionId: second.suggestionId,
        decision: "accept",
      }),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    const got = await call(s.partner.token, s.firmId, "GET", "/api/d4/draft-critique/getDraftCritique", {
      critiqueId: critique.critiqueId,
    })
    expect(got.status).toBe(200)
    const view = got.body as { appliedBody: string; suggestions: Array<{ suggestionId: string; status: string }> }
    expect(view.suggestions.find((row) => row.suggestionId === first.suggestionId)?.status).toBe("accepted")
    expect(view.suggestions.find((row) => row.suggestionId === second.suggestionId)?.status).toBe("accepted")
    expect(view.appliedBody).toContain(first.text)
    expect(view.appliedBody).toContain(second.text)
  })

  it("critiques DOCX text past the vault preview and rejects an over-long package", async () => {
    const s = await seed()
    const tail = "TAIL-PRAYER-CLAUSE"
    const reviewed = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "docx",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      docxBase64: storedDocx(`${"C".repeat(20_040)} ${tail}`).toString("base64"),
    })
    expect(reviewed.status).toBe(200)
    expect((reviewed.body as { sourceText: string }).sourceText).toContain(tail)
    const over = await call(s.partner.token, s.firmId, "POST", "/api/d4/draft-critique/reviewDraft", {
      kind: "docx",
      documentTypeId: "constitutional_petition_199",
      matterId: s.matterId,
      classification: "confidential",
      docxBase64: storedDocx("D".repeat(80_020)).toString("base64"),
    })
    expect(over.status).toBe(400)
    expect((over.body as { error?: { code?: string } }).error?.code).toBe("docx_too_long")
  })
})
