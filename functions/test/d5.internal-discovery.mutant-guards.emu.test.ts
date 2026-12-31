/**
 * ME R1 Module 32 — guards that fail if access, label fold, membership or law-marking mutants regress.
 */
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"
import { markUnverifiedExcerpt } from "../src/d5/knowledge/classify"
import { createRouter, ROUTES } from "../src/http/router"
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
        "x-forwarded-for": `10.32.1.${Math.floor(Math.random() * 200) + 1}`,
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

describe.skipIf(!EMULATORS)("Module 32 mutant guards (ME R1)", () => {
  afterEach(async () => {
    await adminAuth().deleteUsers((await adminAuth().listUsers(1000)).users.map((u) => u.uid))
  })

  it("membership rule A1: missing active means active; present non-true is inactive", () => {
    expect(membershipIsActive({})).toBe(true)
    expect(membershipIsActive({ active: true })).toBe(true)
    expect(membershipIsActive({ active: false })).toBe(false)
    expect(membershipIsActive({ active: "yes" })).toBe(false)
    expect(membershipIsActive({ active: 1 })).toBe(false)
    expect(membershipIsActive({ active: null })).toBe(false)
  })

  it("mutant V1: law citations in excerpts carry [REQUIRES VERIFICATION]", () => {
    const marked = markUnverifiedExcerpt("Bail per 2099 SCMR 9997 and PLD 2099 SC 7777")
    expect(marked).toContain("[REQUIRES VERIFICATION]")
    expect(marked).toMatch(/2099 SCMR 9997/)
    expect(marked).toMatch(/PLD 2099 SC 7777/)
  })

  it("mutant L1: upgraded live matter label excludes search hit", async () => {
    const firmId = uniq("id-r1-l1")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const [id, cls, title] of [
      [target, "confidential", "Target bail"],
      [source, "confidential", "Source bail"],
    ] as const) {
      await adminDb().collection("matters").doc(id).set({ firmId, title, classification: cls, status: "open" })
      await adminDb()
        .collection("matter_members")
        .doc(`${id}_${partner.uid}`)
        .set({ firmId, matterId: id, userId: partner.uid, role: "associate" })
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        classification: "confidential",
        proposition: "Prior bail approach on statutory power",
        matterIds: [source],
        createdBy: partner.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb().collection("matters").doc(source).update({ classification: "privileged-restricted" })
    const search = await routerCall(partner.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    const items = (search.body as { items: unknown[] }).items
    expect(items).toEqual([])
  })

  it("mutant A2/R1: partner without source membership cannot reuse", async () => {
    const firmId = uniq("id-r1-a2")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "Source", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${partner.uid}`)
      .set({ firmId, matterId: target, userId: partner.uid, role: "partner" })
    await adminDb()
      .collection("matter_members")
      .doc(`${source}_${associate.uid}`)
      .set({ firmId, matterId: source, userId: associate.uid, role: "associate" })
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        classification: "confidential",
        proposition: "Bail note for reuse test",
        matterIds: [source],
        createdBy: associate.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const reuse = await routerCall(partner.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "research_note",
      artifactId: noteId,
    })
    expect(reuse.status).toBe(404)
  })

  it("mutant T1: inactive target membership yields 404 on search", async () => {
    const firmId = uniq("id-r1-t1")
    const target = uniq("id-tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${user.uid}`)
      .set({ firmId, matterId: target, userId: user.uid, role: "associate", active: false })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(404)
  })

  it("mutant LOW: privileged source cannot reuse into internal target matter", async () => {
    const firmId = uniq("id-r1-low")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "internal", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "Source", classification: "confidential", status: "open" })
    for (const id of [target, source]) {
      await adminDb()
        .collection("matter_members")
        .doc(`${id}_${user.uid}`)
        .set({ firmId, matterId: id, userId: user.uid, role: "associate" })
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        classification: "privileged-restricted",
        proposition: "Privileged bail strategy",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const reuse = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "research_note",
      artifactId: noteId,
    })
    expect(reuse.status).toBe(404)
  })

  it("mutant A2: inactive source membership excludes note from search", async () => {
    const firmId = uniq("id-r1-a2s")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "Source", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${user.uid}`)
      .set({ firmId, matterId: target, userId: user.uid, role: "associate" })
    await adminDb()
      .collection("matter_members")
      .doc(`${source}_${user.uid}`)
      .set({ firmId, matterId: source, userId: user.uid, role: "associate", active: 1 })
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        classification: "confidential",
        proposition: "Bail inactive source membership",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant E2: unknown search types filter is 400 invalid_query", async () => {
    const firmId = uniq("id-r1-e2")
    const target = uniq("id-tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${user.uid}`)
      .set({ firmId, matterId: target, userId: user.uid, role: "associate" })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
      types: "draft,not_real",
    })
    expect(search.status).toBe(400)
    expect((search.body as { error?: { code?: string } }).error?.code).toBe("invalid_query")
  })

  it("mutant E1: unknown artifact type is 400 invalid_query", async () => {
    const firmId = uniq("id-r1-e1")
    const target = uniq("id-tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${user.uid}`)
      .set({ firmId, matterId: target, userId: user.uid, role: "associate" })
    const reuse = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "unknown_type",
      artifactId: "abcd1234",
    })
    expect(reuse.status).toBe(400)
    expect((reuse.body as { error?: { code?: string } }).error?.code).toBe("invalid_query")
  })
})