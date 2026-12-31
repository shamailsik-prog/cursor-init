/**
 * ME R3: one guard per mutant ID; each mutant patch under tests/mutants/m32/<ID>.patch
 * must make this file's matching test fail with AssertionError until reversed.
 */
import { randomUUID } from "node:crypto"
import { FieldValue } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { visibleResearchNote } from "../src/d5/internalDiscovery/access"
import type { Caller } from "../src/p5/auth"
import { versionId } from "../src/d4/drafts"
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

describe.skipIf(!EMULATORS)("Module 32 ME R3 mutant kills", () => {
  afterEach(async () => {
    await adminAuth().deleteUsers((await adminAuth().listUsers(1000)).users.map((u) => u.uid))
  })

  it("kill L2: invalid live matter label excludes catalogue hits", async () => {
    const firmId = uniq("m32-l2")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmId).set({ name: "L2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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

  it("kill L3: upgraded stored research note classification excludes hit", async () => {
    const firmId = uniq("m32-l3")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmId).set({ name: "L3", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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

  it("kill L4: argument set citation upgrade excludes hit", async () => {
    const firmId = uniq("m32-l4")
    const target = uniq("tgt")
    const source = uniq("src")
    const setId = uniq("set")
    await adminDb().collection("firms").doc(firmId).set({ name: "L4", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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
        points: [{ title: "Bail point", argument: "Custody bail statutory" }],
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

  it("kill A2: non-boolean inactive source membership excludes catalogue hits", async () => {
    const firmId = uniq("m32-a2")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmId).set({ name: "A2", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "T", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "S", classification: "confidential", status: "open" })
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

  it("kill R1: intern without research permission cannot search", async () => {
    const firmId = uniq("m32-r1")
    const target = uniq("tgt")
    await adminDb().collection("firms").doc(firmId).set({ name: "R1", plan: "internal", dataResidency: "PK" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "T", classification: "confidential", status: "open" })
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

  it("kill F1: foreign firm cannot reuse another firm's research note", async () => {
    const firmA = uniq("firm-a")
    const firmB = uniq("firm-b")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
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
    const noteRow = (await adminDb().collection("research_notes").doc(noteId).get()).data()!
    const foreignCaller: Caller = { uid: foreign.uid, firmId: firmB, role: "associate", clearanceLevel: "confidential" }
    expect(await visibleResearchNote(foreignCaller, noteRow)).toBe(false)
    const reuse = await routerCall(foreign.token, firmB, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "research_note",
      artifactId: noteId,
    })
    expect(reuse.status).toBe(404)
  })

  it("kill F2: similar matters hides other firms' artefacts", async () => {
    const firmA = uniq("firm-a")
    const firmB = uniq("firm-b")
    const targetB = uniq("tgt-b")
    const sourceA = uniq("src-a")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmA).set({ name: "A", plan: "internal", dataResidency: "PK" })
    await adminDb().collection("firms").doc(firmB).set({ name: "B", plan: "internal", dataResidency: "PK" })
    const aUser = await mintIdToken({ firmId: firmA, role: "associate", clearanceLevel: "confidential" })
    const bUser = await mintIdToken({ firmId: firmB, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(sourceA).set({ firmId: firmA, title: "A", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(targetB).set({ firmId: firmB, title: "B", classification: "confidential", status: "open" })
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
    const noteRow = (await adminDb().collection("research_notes").doc(noteId).get()).data()!
    const bCaller: Caller = { uid: bUser.uid, firmId: firmB, role: "associate", clearanceLevel: "confidential" }
    expect(await visibleResearchNote(bCaller, noteRow)).toBe(false)
    const similar = await routerCall(bUser.token, firmB, "GET", "/api/d5/internal-discovery/getSimilarMatters", {
      targetMatterId: targetB,
      q: "bail",
    })
    expect(similar.status).toBe(200)
    expect((similar.body as { items: unknown[] }).items).toEqual([])
  })

  it("kill V1: search excerpt alone tags law citations", async () => {
    const firmId = uniq("m32-v1")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmId).set({ name: "V1", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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
        proposition: "Neutral title",
        settledPosition: "Bail follows PLD 2099 SC 7777 on discretion",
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
    expect(items[0]!.excerpt).toContain("[REQUIRES VERIFICATION]")
    expect(items[0]!.excerpt).toMatch(/PLD 2099 SC 7777/)
  })

  it("kill VF: privileged draft version must not reuse into confidential target", async () => {
    const firmId = uniq("m32-vf")
    const target = uniq("tgt")
    const source = uniq("src")
    const draftId = uniq("drf")
    await adminDb().collection("firms").doc(firmId).set({ name: "VF", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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
        title: "Bail draft",
        classification: "confidential",
        currentVersion: 1,
        status: "draft",
        createdBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(versionId(draftId, 1))
      .set({
        firmId,
        draftId,
        matterId: source,
        version: 1,
        classification: "privileged-restricted",
        body: "Privileged bail reasoning on custody and statutory power.",
        createdBy: user.uid,
      })
    const reuse = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: target,
      artifactType: "draft",
      artifactId: draftId,
    })
    expect(reuse.status).toBe(404)
    if (reuse.status === 200) {
      expect((reuse.body as { classification?: string }).classification).not.toBe("privileged-restricted")
    }
  })

  it("kill PB: partner without source membership sees no catalogue hits", async () => {
    const firmId = uniq("m32-pb")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    await adminDb().collection("firms").doc(firmId).set({ name: "PB", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matters").doc(target).set({ firmId, title: "T", classification: "confidential", status: "open" })
    await adminDb().collection("matters").doc(source).set({ firmId, title: "S", classification: "confidential", status: "open" })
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
    const noteRow = (await adminDb().collection("research_notes").doc(noteId).get()).data()!
    const partnerCaller: Caller = {
      uid: partner.uid,
      firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    }
    expect(await visibleResearchNote(partnerCaller, noteRow)).toBe(false)
    const search = await routerCall(partner.token, firmId, "GET", "/api/d5/internal-discovery/searchInternal", {
      targetMatterId: target,
      q: "bail",
    })
    expect(search.status).toBe(200)
    expect((search.body as { items: unknown[] }).items).toEqual([])
  })

  it("kill RH: replay after live artifact upgrade is 404 via replayAccessHook", async () => {
    const firmId = uniq("m32-rh")
    const target = uniq("tgt")
    const source = uniq("src")
    const noteId = uniq("note")
    const key = randomUUID()
    await adminDb().collection("firms").doc(firmId).set({ name: "RH", plan: "internal", dataResidency: "PK" })
    const user = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    for (const id of [target, source]) {
      await adminDb().collection("matters").doc(id).set({ firmId, title: "M", classification: "confidential", status: "open" })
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
    await adminDb().collection("research_notes").doc(noteId).update({ classification: "privileged-restricted" })
    const replay = await routerCall(user.token, firmId, "POST", "/api/d5/internal-discovery/reuseArtifact", payload, key)
    expect(replay.status).toBe(404)
  })
})