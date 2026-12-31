/**
 * D7 Trial Case Analyzer routes. Synthetic data only. No provider keys.
 */
import { randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { ocrTextId } from "../src/p1/ocrCall"
import { viaApi, ApiError } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import { ROUTES, createRouter } from "../src/http/router"

const HASH = "ab".repeat(32)
const SCAN_HASH = "cd".repeat(32)
const PLAINT = "The plaintiff filed the plaint on 2024-01-10.\nThe court ordered notice on 2024-02-01.\nThe defendant admitted the agreement.\n"

const listSources = viaApi<{ items: Array<{ kind: string; id: string; title: string; classification: string }> }>("listTrialSources")
const ingest = viaApi<{
  matterId: string
  status: string
  classification: string
  groundedOnly: boolean
  chronology: Array<{ date: string; sourceRef: { citation: string; pageUnknown: boolean } }>
  unread: Array<{ id: string; reason: string }>
  overview: { assessmentAndNextSteps: string; caseOverview: string }
}>("ingestTrialFile")
const getBrief = viaApi<{ status: string; classification: string; chronology: Array<{ date: string }> }>("getTrialBrief")
const refresh = viaApi<{ status: string; classification: string; chronology: Array<{ date: string; event: string }> }>("refreshTrialBrief")
const exportBrief = viaApi<{ filename: string; bytesBase64: string; transmitted: boolean; filed: boolean }>("exportTrialBrief")

function call<T>(api: (c: never) => Promise<T>, token: string, data: Record<string, unknown>): Promise<T> {
  return api({ token, data } as never)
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

async function routerCall(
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
        authorization: `Bearer ${token}`,
        "x-firm-id": firmId,
        "content-type": "application/json",
        "idempotency-key": method === "POST" ? idempotencyKey || randomUUID() : "",
        "x-forwarded-for": `10.41.0.${Math.floor(Math.random() * 200) + 1}`,
      },
      body: method === "POST" ? data : undefined,
      query: method === "GET" ? data : undefined,
      rawBody: Buffer.from(method === "POST" ? JSON.stringify(data) : ""),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}

async function seed() {
  const firmId = uniq("tr-firm")
  const otherFirm = uniq("tr-other")
  const matterId = uniq("tr-matter")
  const otherMatter = uniq("tr-matter-b")
  const documentId = uniq("tr-doc")
  const scanId = uniq("tr-scan")
  const draftId = uniq("tr-draft")
  await adminDb().collection("firms").doc(firmId).set({ name: "Trial firm", plan: "internal", dataResidency: "PK" })
  await adminDb().collection("firms").doc(otherFirm).set({ name: "Other firm", plan: "internal", dataResidency: "PK" })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const limited = await mintIdToken({ firmId, role: "associate", clearanceLevel: "internal" })
  const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
  const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const foreign = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    title: "Synthetic trial matter",
    classification: "confidential",
    status: "open",
  })
  await adminDb().collection("matters").doc(otherMatter).set({
    firmId,
    title: "Other matter",
    classification: "confidential",
    status: "open",
  })
  for (const member of [partner, limited, intern]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${member.uid}`).set({
      firmId,
      matterId,
      userId: member.uid,
      role: member === intern ? "intern" : member === limited ? "associate" : "partner",
      active: true,
    })
  }
  await adminDb().collection("matter_members").doc(`${otherMatter}_${partner.uid}`).set({
    firmId,
    matterId: otherMatter,
    userId: partner.uid,
    role: "partner",
    active: true,
  })
  await adminDb().collection("documents").doc(documentId).set({
    id: documentId,
    firmId,
    matterId,
    contentHash: HASH,
    sourceChannel: "web",
    classification: "confidential",
    mimeType: "application/pdf",
    storagePath: `memory://${firmId}/${documentId}`,
    isImmutable: true,
    byteSize: PLAINT.length,
    objectVersion: 1,
    uploadedBy: partner.uid,
    objectBytesStatus: "available",
  })
  await adminDb().collection("document_vault_meta").doc(documentId).set({
    firmId,
    matterId,
    classification: "confidential",
    title: "Synthetic plaint",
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
      classification: "confidential",
      contentHash: HASH,
      text: PLAINT,
      truncated: false,
      provider: "local-ocr-stub",
      confidence: 1,
      lowConfidence: false,
      mimeType: "application/pdf",
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  await adminDb().collection("documents").doc(scanId).set({
    id: scanId,
    firmId,
    matterId,
    contentHash: SCAN_HASH,
    sourceChannel: "web",
    classification: "confidential",
    mimeType: "image/png",
    storagePath: `memory://${firmId}/${scanId}`,
    isImmutable: true,
    byteSize: 12,
    objectVersion: 1,
    uploadedBy: partner.uid,
    objectBytesStatus: "available",
  })
  await adminDb().collection("document_vault_meta").doc(scanId).set({
    firmId,
    matterId,
    classification: "confidential",
    title: "Image scan",
    filename: "scan.png",
    labels: [],
  })
  await adminDb().collection("drafts").doc(draftId).set({
    firmId,
    matterId,
    documentTypeId: "constitutional_petition_199",
    title: "Undated note",
    classification: "confidential",
    status: "draft",
    currentVersion: 1,
    currentBodySha256: "ef".repeat(32),
    locked: false,
    masterVersion: null,
    gateResult: null,
    createdBy: partner.uid,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  })
  await adminDb()
    .collection("draft_versions")
    .doc(`${draftId}_1`)
    .set({
      firmId,
      matterId,
      draftId,
      version: 1,
      title: "Undated note",
      body: "The parties exchanged correspondence without a date.",
      classification: "confidential",
      bodySha256: "ef".repeat(32),
      kind: "create",
      createdBy: partner.uid,
      createdAt: Timestamp.now(),
    })
  return { firmId, otherFirm, matterId, otherMatter, documentId, scanId, draftId, partner, limited, intern, outsider, foreign }
}

describe.skipIf(!EMULATORS)("D7 trial analyzer (emulator)", () => {
  afterEach(() => {
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      Reflect.deleteProperty(process.env, key)
    }
  })

  it("lists readable sources, builds a grounded brief, and cites a confirmed page", async () => {
    const s = await seed()
    const listed = await call(listSources, s.partner.token, { firmId: s.firmId, matterId: s.matterId })
    expect(listed.items.some((row) => row.id === s.documentId && row.title === "Synthetic plaint")).toBe(true)
    expect(listed.items.some((row) => row.id === s.draftId)).toBe(true)

    const built = await call(ingest, s.partner.token, {
      firmId: s.firmId,
      matterId: s.matterId,
      items: [
        { kind: "document", id: s.documentId, confirmedPage: 1 },
        { kind: "draft", id: s.draftId },
        { kind: "document", id: s.scanId },
      ],
    })
    expect(built.status).toBe("fresh")
    expect(built.classification).toBe("confidential")
    expect(built.groundedOnly).toBe(true)
    expect(built.chronology.map((row) => row.date)).toEqual(["2024-01-10", "2024-02-01"])
    expect(built.chronology[0]?.sourceRef.citation).toBe("Synthetic plaint (document " + s.documentId + ", page 1)")
    expect(built.chronology[0]?.sourceRef.pageUnknown).toBe(false)
    expect(built.unread).toEqual([
      { kind: "document", id: s.scanId, title: "Image scan", reason: "unreadable or image-only; contents not invented" },
    ])
    expect(built.overview.assessmentAndNextSteps).toContain("No confidence percentage")
    expect(JSON.stringify(built)).not.toMatch(/\d+%/)
  })

  it("cites line and page unknown when the lawyer did not confirm a page", async () => {
    const s = await seed()
    const built = await call(ingest, s.partner.token, {
      firmId: s.firmId,
      matterId: s.matterId,
      items: [{ kind: "document", id: s.documentId }],
    })
    expect(built.chronology[0]?.sourceRef.citation).toContain("line 1, page unknown")
    expect(built.chronology[0]?.sourceRef.pageUnknown).toBe(true)
  })

  it("marks the brief stale when a selected source changes and refresh rebuilds it", async () => {
    const s = await seed()
    await call(ingest, s.partner.token, {
      firmId: s.firmId,
      matterId: s.matterId,
      items: [{ kind: "document", id: s.documentId, confirmedPage: 1 }],
    })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, s.documentId, HASH))
      .update({ text: `${PLAINT}A later hearing was listed on 2024-03-15.\n` })
    const stale = await call(getBrief, s.partner.token, { firmId: s.firmId, matterId: s.matterId })
    expect(stale.status).toBe("stale")
    const rebuilt = await call(refresh, s.partner.token, { firmId: s.firmId, matterId: s.matterId })
    expect(rebuilt.status).toBe("fresh")
    expect(rebuilt.chronology.map((row) => row.date)).toEqual(["2024-01-10", "2024-02-01", "2024-03-15"])
  })

  it("never lowers classification on rebuild and 404s above-clearance, cross-matter, and foreign callers", async () => {
    const s = await seed()
    await call(ingest, s.partner.token, {
      firmId: s.firmId,
      matterId: s.matterId,
      items: [{ kind: "document", id: s.documentId, confirmedPage: 1 }],
    })
    await adminDb().collection("documents").doc(s.documentId).update({ classification: "privileged" })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, s.documentId, HASH))
      .update({ classification: "privileged" })
    await expect(call(getBrief, s.limited.token, { firmId: s.firmId, matterId: s.matterId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const rebuilt = await call(refresh, s.partner.token, { firmId: s.firmId, matterId: s.matterId })
    expect(rebuilt.status).toBe("fresh")
    const stored = await adminDb().collection("trial_briefs").doc(s.matterId).get()
    expect(stored.data()?.classification).toBe("privileged")
    await adminDb().collection("documents").doc(s.documentId).update({ classification: "confidential" })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, s.documentId, HASH))
      .update({ classification: "confidential" })
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "confidential" })
    const held = await call(refresh, s.partner.token, { firmId: s.firmId, matterId: s.matterId })
    expect(held.classification).toBe("privileged")
    const heldStored = await adminDb().collection("trial_briefs").doc(s.matterId).get()
    expect(heldStored.data()?.classification).toBe("privileged")
    const confidentialReader = await mintIdToken({ firmId: s.firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${confidentialReader.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: confidentialReader.uid,
      role: "associate",
      active: true,
    })
    await expect(call(getBrief, confidentialReader.token, { firmId: s.firmId, matterId: s.matterId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })

    await expect(call(getBrief, s.outsider.token, { firmId: s.firmId, matterId: s.matterId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(call(getBrief, s.foreign.token, { firmId: s.otherFirm, matterId: s.matterId })).rejects.toBeInstanceOf(ApiError)
    await expect(call(listSources, s.intern.token, { firmId: s.firmId, matterId: s.matterId })).rejects.toMatchObject({
      status: 403,
    })
  })

  it("exports a download-only brief and sends Cache-Control no-store", async () => {
    const s = await seed()
    await call(ingest, s.partner.token, {
      firmId: s.firmId,
      matterId: s.matterId,
      items: [{ kind: "document", id: s.documentId, confirmedPage: 1 }],
    })
    const exported = await call(exportBrief, s.partner.token, { firmId: s.firmId, matterId: s.matterId, format: "pdf" })
    expect(exported.filename).toBe(`trial-brief-${s.matterId}.pdf`)
    expect(exported.filed).toBe(false)
    expect(exported.transmitted).toBe(false)
    expect(exported.bytesBase64.length).toBeGreaterThan(20)
    const listed = await routerCall(s.partner.token, s.firmId, "GET", "/api/d7/trial/listTrialSources", { matterId: s.matterId })
    expect(listed.status).toBe(200)
    expect(listed.headers["cache-control"]).toBe("no-store")
  })

  it("F09: ingestTrialFile same-key replay is redacted after clearance drop or membership removal", async () => {
    const s = await seed()
    const key = randomUUID()
    const body = {
      matterId: s.matterId,
      items: [{ kind: "document", id: s.documentId, confirmedPage: 1 }],
    }
    const first = await routerCall(s.partner.token, s.firmId, "POST", "/api/d7/trial/ingestTrialFile", body, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("2024-01-10")
    const replay = await routerCall(s.partner.token, s.firmId, "POST", "/api/d7/trial/ingestTrialFile", body, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true })
    expect(JSON.stringify(replay.body)).not.toContain("2024-01-10")

    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await routerCall(loweredToken, s.firmId, "POST", "/api/d7/trial/ingestTrialFile", body, key)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("2024-01-10")

    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "privileged-restricted" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const restoredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const removed = await routerCall(restoredToken, s.firmId, "POST", "/api/d7/trial/ingestTrialFile", body, key)
    expect(removed.status).toBe(404)
    expect((removed.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(removed.body)).not.toContain("2024-01-10")
  })
})
