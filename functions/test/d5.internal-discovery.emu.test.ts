/**
 * Module 32 internal precedent discovery. Synthetic data only.
 */
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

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
        "x-forwarded-for": `10.32.0.${Math.floor(Math.random() * 200) + 1}`,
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

async function seed() {
  const firmId = uniq("id-firm")
  const otherFirm = uniq("id-other")
  const targetMatter = uniq("id-target")
  const sourceMatter = uniq("id-source")
  const noteId = uniq("id-note")
  await adminDb().collection("firms").doc(firmId).set({ name: "ID firm", plan: "internal", dataResidency: "PK" })
  await adminDb().collection("firms").doc(otherFirm).set({ name: "Other firm", plan: "internal", dataResidency: "PK" })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const foreign = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
  for (const [id, title] of [
    [targetMatter, "Target matter for new bail work"],
    [sourceMatter, "Prior bail matter"],
  ] as const) {
    await adminDb().collection("matters").doc(id).set({
      firmId,
      title,
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${id}_${partner.uid}`).set({
      firmId,
      matterId: id,
      userId: partner.uid,
      role: "partner",
      active: true,
    })
  }
  await adminDb().collection("research_notes").doc(noteId).set({
    firmId,
    proposition: "Synthetic bail under section 497 discretion",
    area: "Criminal",
    forum: "Sessions",
    matterIds: [sourceMatter],
    classification: "confidential",
    maxCitationClassification: "confidential",
    status: "active",
    origin: "asked",
    currentVersion: 1,
    citationsInForce: [],
    removed: [],
    createdBy: partner.uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  })
  return { firmId, otherFirm, targetMatter, sourceMatter, noteId, partner, foreign }
}

describe.skipIf(!EMULATORS)("Module 32 internal discovery (emulator)", () => {
  afterEach(() => {
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      if (process.env[key]) Reflect.deleteProperty(process.env, key)
    }
  })

  it("keyword searchInternal returns hits from another matter the caller can read", async () => {
    const s = await seed()
    const out = await routerCall(s.partner.token, s.firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: s.targetMatter,
      q: "bail discretion",
    })
    expect(out.status).toBe(200)
    const body = out.body as { mode: string; items: Array<{ artifactType: string; artifactId: string; score: number }> }
    expect(body.mode).toBe("keyword")
    expect(body.items.some((row) => row.artifactId === s.noteId && row.artifactType === "research_note")).toBe(true)
    expect(out.headers["cache-control"]).toBe("no-store")
  })

  it("getSimilarMatters ranks the source matter", async () => {
    const s = await seed()
    const out = await routerCall(s.partner.token, s.firmId, "GET", "/api/d5/internal-discovery/getSimilarMatters", {
      targetMatterId: s.targetMatter,
      q: "bail",
    })
    expect(out.status).toBe(200)
    const items = (out.body as { items: Array<{ matterId: string }> }).items
    expect(items[0]?.matterId).toBe(s.sourceMatter)
  })

  it("reuseArtifact returns masked text and refuses cross-firm artifact ids", async () => {
    const s = await seed()
    const reuse = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: s.targetMatter,
      artifactType: "research_note",
      artifactId: s.noteId,
    })
    expect(reuse.status).toBe(200)
    const body = reuse.body as { maskedText: string; classification: string; reviewRequired: boolean; matterIds: string[] }
    expect(body.reviewRequired).toBe(true)
    expect(body.classification).toBe("confidential")
    expect(body.matterIds).toEqual(expect.arrayContaining([s.targetMatter, s.sourceMatter]))
    expect(body.maskedText.toLowerCase()).toContain("bail")
    const foreign = await routerCall(s.foreign.token, s.otherFirm, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: s.targetMatter,
      artifactType: "research_note",
      artifactId: s.noteId,
    })
    expect(foreign.status).toBe(404)
  })

  it("F09: reuseArtifact replay redacts after clearance drop or membership removal", async () => {
    const s = await seed()
    const key = randomUUID()
    const payload = {
      targetMatterId: s.targetMatter,
      artifactType: "research_note",
      artifactId: s.noteId,
    }
    const first = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("bail")
    const replay = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true })
    expect(JSON.stringify(replay.body)).not.toContain("497")
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await routerCall(loweredToken, s.firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(lowered.status).toBe(404)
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
    await adminDb().collection("matter_members").doc(`${s.sourceMatter}_${s.partner.uid}`).delete()
    const removed = await routerCall(restoredToken, s.firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(removed.status).toBe(404)
  })
})