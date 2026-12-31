/**
 * ME R1 Module 32 — guards that fail if access, label fold, membership or law-marking mutants regress.
 */
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"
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

describe.skipIf(!EMULATORS)("Module 32 mutant guards (ME R1 + R2)", () => {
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

  it("mutant V1: search excerpt tags law citations [REQUIRES VERIFICATION]", async () => {
    const firmId = uniq("id-r2-v1")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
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
        classification: "confidential",
        proposition: "Bail follows PLD 2099 SC 7777 and 2099 SCMR 9997 on discretion",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    const items = (search.body as { items: Array<{ excerpt: string; title: string }> }).items
    expect(items.length).toBeGreaterThan(0)
    const text = `${items[0]!.title} ${items[0]!.excerpt}`
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).toMatch(/PLD 2099 SC 7777/)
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

  it("mutant MED-A: existing and missing drafts both 404 for same-firm non-member", async () => {
    const firmId = uniq("id-r2-med-a")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const draftId = uniq("id-drf")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const owner = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "Source", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${outsider.uid}`)
      .set({ firmId, matterId: target, userId: outsider.uid, role: "associate" })
    await adminDb()
      .collection("matter_members")
      .doc(`${source}_${owner.uid}`)
      .set({ firmId, matterId: source, userId: owner.uid, role: "associate" })
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId: source,
        title: "Bail skeleton draft",
        classification: "confidential",
        currentVersion: 1,
        status: "draft",
        createdBy: owner.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({
        firmId,
        draftId,
        matterId: source,
        version: 1,
        classification: "confidential",
        body: "The bail application skeleton discusses custody and release.",
        createdBy: owner.uid,
      })
    const payload = { targetMatterId: target, artifactType: "draft", artifactId: draftId }
    const existing = await routerCall(outsider.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload)
    const missing = await routerCall(outsider.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      ...payload,
      artifactId: uniq("id-missing"),
    })
    expect(existing.status).toBe(404)
    expect(missing.status).toBe(404)
    expect((existing.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect((missing.body as { error?: { code?: string } }).error?.code).toBe("not_found")
  })

  it("mutant VF: privileged draft version under confidential draft is excluded from search", async () => {
    const firmId = uniq("id-r2-vf")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const draftId = uniq("id-drf")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
      await adminDb()
        .collection("matter_members")
        .doc(`${id}_${user.uid}`)
        .set({ firmId, matterId: id, userId: user.uid, role: "associate" })
    }
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId: source,
        title: "Draft bail memo",
        classification: "confidential",
        currentVersion: 1,
        status: "draft",
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({
        firmId,
        draftId,
        matterId: source,
        version: 1,
        classification: "privileged-restricted",
        body: "Privileged bail reasoning on statutory power and custody.",
        createdBy: user.uid,
      })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
      types: "draft",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant PB: non-member partner sees no search hits", async () => {
    const firmId = uniq("id-r2-pb")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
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
        proposition: "Partner bypass bail note",
        matterIds: [source],
        createdBy: associate.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const search = await routerCall(partner.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant RH: replay after source membership removal is 404", async () => {
    const firmId = uniq("id-r2-rh")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    const key = randomUUID()
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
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
        classification: "confidential",
        proposition: "Replay bail note",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const payload = { targetMatterId: target, artifactType: "research_note", artifactId: noteId }
    const first = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${source}_${user.uid}`).delete()
    const replay = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(replay.status).toBe(404)
  })

  it("mutant L2: matter with removed label excludes artefacts", async () => {
    const firmId = uniq("id-r2-l2")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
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
        classification: "confidential",
        proposition: "Label removed bail",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb().collection("matters").doc(source).update({ classification: "not_a_label" })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant L3: upgraded stored note classification excludes hit", async () => {
    const firmId = uniq("id-r2-l3")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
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
        classification: "confidential",
        proposition: "Note upgrade bail",
        matterIds: [source],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb().collection("research_notes").doc(noteId).update({ classification: "privileged-restricted" })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant L4: argument set citation upgrade excludes hit", async () => {
    const firmId = uniq("id-r2-l4")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const setId = uniq("id-set")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "Matter", classification: "confidential", status: "open" })
      await adminDb()
        .collection("matter_members")
        .doc(`${id}_${user.uid}`)
        .set({ firmId, matterId: id, userId: user.uid, role: "associate" })
    }
    await adminDb()
      .collection("argument_sets")
      .doc(setId)
      .set({
        firmId,
        classification: "confidential",
        maxCitationClassification: "confidential",
        proposition: "Argument bail path",
        matterIds: [source],
        points: [{ title: "Bail point", argument: "Custody and statutory bail" }],
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb().collection("argument_sets").doc(setId).update({ maxCitationClassification: "privileged-restricted" })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
      types: "argument_set",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("mutant A2/R1: target membership active non-boolean blocks search", async () => {
    const firmId = uniq("id-r2-a2t")
    const target = uniq("id-tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${user.uid}`)
      .set({ firmId, matterId: target, userId: user.uid, role: "associate", active: "no" })
    const search = await routerCall(user.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(404)
  })

  it("mutant R1: intern without research permission gets 404 on search", async () => {
    const firmId = uniq("id-r2-r1")
    const target = uniq("id-tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R2", plan: "internal", dataResidency: "PK" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "Target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${intern.uid}`)
      .set({ firmId, matterId: target, userId: intern.uid, role: "intern" })
    const search = await routerCall(intern.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(404)
  })

  it("mutant F1: other firm cannot reuse firm note", async () => {
    const firmA = uniq("id-firm-a")
    const firmB = uniq("id-firm-b")
    const target = uniq("id-tgt")
    const source = uniq("id-src")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmA).set({ name: "A", plan: "internal", dataResidency: "PK" })
    await adminDb().collection("firms").doc(firmB).set({ name: "B", plan: "internal", dataResidency: "PK" })
    const owner = await mintIdToken({ firmId: firmA, role: "associate", clearanceLevel: "confidential" })
    const foreign = await mintIdToken({ firmId: firmB, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId: firmA, title: "M", classification: "confidential", status: "open" })
      await adminDb()
        .collection("matter_members")
        .doc(`${id}_${owner.uid}`)
        .set({ firmId: firmA, matterId: id, userId: owner.uid, role: "associate" })
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId: firmA,
        classification: "confidential",
        proposition: "Cross firm bail",
        matterIds: [source],
        createdBy: owner.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb().collection("matters").doc(target).set({ firmId: firmB })
    await adminDb()
      .collection("matter_members")
      .doc(`${target}_${foreign.uid}`)
      .set({ firmId: firmB, matterId: target, userId: foreign.uid, role: "associate" })
    const reuse = await routerCall(foreign.token, firmB, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "research_note",
      artifactId: noteId,
    })
    expect(reuse.status).toBe(404)
  })

  it("mutant F2: similar matters hides foreign firm artefacts", async () => {
    const firmA = uniq("id-firm-a")
    const firmB = uniq("id-firm-b")
    const targetB = uniq("id-tgt-b")
    const sourceA = uniq("id-src-a")
    const noteId = uniq("id-note")
    await adminDb().collection("firms").doc(firmA).set({ name: "A", plan: "internal", dataResidency: "PK" })
    await adminDb().collection("firms").doc(firmB).set({ name: "B", plan: "internal", dataResidency: "PK" })
    const aUser = await mintIdToken({ firmId: firmA, role: "associate", clearanceLevel: "confidential" })
    const bUser = await mintIdToken({ firmId: firmB, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(sourceA).set({ firmId: firmA, title: "A source", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(targetB).set({ firmId: firmB, title: "B target", classification: "confidential", status: "open" })
    await adminDb()
      .collection("matter_members")
      .doc(`${sourceA}_${aUser.uid}`)
      .set({ firmId: firmA, matterId: sourceA, userId: aUser.uid, role: "associate" })
    await adminDb()
      .collection("matter_members")
      .doc(`${targetB}_${bUser.uid}`)
      .set({ firmId: firmB, matterId: targetB, userId: bUser.uid, role: "associate" })
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId: firmA,
        classification: "confidential",
        proposition: "Firm A only bail",
        matterIds: [sourceA],
        createdBy: aUser.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    const similar = await routerCall(bUser.token, firmB, "GET", "/api/d5/internal-discovery/getSimilarMatters", {
      targetMatterId: targetB,
      q: "bail",
    })
    expect(similar.status).toBe(200)
    expect((similar.body as { items: unknown[] }).items).toEqual([])
  })
})