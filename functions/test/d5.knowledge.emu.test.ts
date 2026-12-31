/**
 * Module 16 knowledge injection routes. Synthetic data only. No provider keys.
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it, vi } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import * as indexWrite from "../src/d5/knowledge/indexWrite"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

const inject = viaApi<{
  sourceId: string
  classification: string
  chunkCount: number
  status: string
  matterId: string | null
}>("injectSource")
const reindex = viaApi<{ sourceId: string; classification: string; chunkCount: number; status: string }>("reindexKnowledge")
const list = viaApi<{ items: Array<{ sourceId: string; title: string; classification: string }> }>("listSources")
const status = viaApi<{ sourceId: string; status: string; classification: string; title: string }>("getInjectionStatus")
const search = viaApi<{
  items: Array<{
    excerpt: string
    classification: string
    sourceId: string
    score: number
    provenance: string
    verification: string
  }>
}>("searchKnowledge")

function call<T>(api: (c: never) => Promise<T>, token: string, data: Record<string, unknown>, headers?: Record<string, string>): Promise<T> {
  return api({ token, data, headers } as never)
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
        "x-forwarded-for": `10.31.0.${Math.floor(Math.random() * 200) + 1}`,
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
  const firmId = uniq("kn-firm")
  const otherFirm = uniq("kn-other")
  const matterId = uniq("kn-matter")
  const otherMatter = uniq("kn-matter-b")
  await adminDb().collection("firms").doc(firmId).set({ name: "Knowledge firm", plan: "internal", dataResidency: "PK" })
  await adminDb().collection("firms").doc(otherFirm).set({ name: "Other firm", plan: "internal", dataResidency: "PK" })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const limitedPartner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "internal" })
  const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
  const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
  const client = await mintIdToken({ firmId, role: "client", clearanceLevel: "public" })
  const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const foreign = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    title: "Synthetic knowledge matter",
    classification: "confidential",
    status: "open",
  })
  await adminDb().collection("matters").doc(otherMatter).set({
    firmId,
    title: "Other matter",
    classification: "confidential",
    status: "open",
  })
  for (const uid of [partner.uid, limitedPartner.uid, associate.uid, clerk.uid, intern.uid]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
      firmId,
      matterId,
      userId: uid,
      role:
        uid === intern.uid
          ? "intern"
          : uid === associate.uid
            ? "associate"
            : uid === clerk.uid
              ? "clerk"
              : "partner",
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
  return {
    firmId,
    otherFirm,
    matterId,
    otherMatter,
    partner,
    limitedPartner,
    associate,
    clerk,
    intern,
    client,
    outsider,
    foreign,
  }
}

describe.skipIf(!EMULATORS)("Module 16 knowledge injection (emulator)", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      if (process.env[key]) {
        const name = key
        Reflect.deleteProperty(process.env, name)
      }
    }
  })

  it("injects pasted DNA, lists it, reports status, rebuilds, and keyword-searches", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Master Drafting DNA",
      sourceType: "drafting_dna",
      classification: "internal",
      text: "Opening of a bail petition under section 497 CrPC. The applicant is a law abiding citizen.",
    })
    expect(injected.status).toBe("ready")
    expect(injected.classification).toBe("internal")
    expect(injected.chunkCount).toBeGreaterThan(0)
    expect(injected.matterId).toBeNull()
    const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "10" })
    expect(listed.items.some((row) => row.sourceId === injected.sourceId)).toBe(true)
    const st = await call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    expect(st.status).toBe("ready")
    expect(st.title).toBe("Master Drafting DNA")
    const rebuilt = await call(reindex, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    expect(rebuilt.classification).toBe("internal")
    expect(rebuilt.chunkCount).toBeGreaterThan(0)
    const found = await call(search, s.partner.token, { firmId: s.firmId, q: "bail 497" })
    expect(found.items.length).toBeGreaterThan(0)
    expect(found.items[0]?.excerpt.toLowerCase()).toContain("bail")
    expect(found.items[0]?.excerpt).toContain("[REQUIRES VERIFICATION]")
    expect(found.items.every((row) => row.classification === "internal")).toBe(true)
    expect(found.items.every((row) => row.provenance === "user_supplied")).toBe(true)
    expect(found.items.every((row) => row.verification === "UNVERIFIED")).toBe(true)
  })

  it("refuses URL fetch fields with 400 invalid_query", async () => {
    const s = await seed()
    await expect(
      call(inject, s.partner.token, {
        firmId: s.firmId,
        kind: "paste",
        title: "Remote",
        sourceType: "treatise",
        classification: "internal",
        text: "Synthetic treatise.",
        url: "https://example.test/treatise",
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_query" })
    const out = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/knowledge/injectSource", {
      kind: "url",
      title: "Remote",
      sourceType: "treatise",
      classification: "internal",
      text: "Synthetic treatise.",
    })
    expect(out.status).toBe(400)
    expect((out.body as { error?: { code?: string } }).error?.code).toBe("invalid_query")
    expect(out.headers["cache-control"]).toBe("no-store")
  })

  it("404s above-clearance and cross-matter search hits and status", async () => {
    const s = await seed()
    const privileged = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Privileged DNA",
      sourceType: "drafting_dna",
      classification: "privileged",
      text: "Privileged opening about habeas and remand.",
    })
    const matterBound = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Matter notes",
      sourceType: "notes",
      classification: "confidential",
      matterId: s.matterId,
      text: "Confidential notes about the remanding court.",
    })
    const assocSearch = await call(search, s.associate.token, { firmId: s.firmId, q: "habeas remand" })
    expect(assocSearch.items.every((row) => row.classification !== "privileged")).toBe(true)
    expect(assocSearch.items.every((row) => row.sourceId !== privileged.sourceId)).toBe(true)
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: privileged.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const outsiderSearch = await call(search, s.outsider.token, { firmId: s.firmId, q: "remanding court" })
    expect(outsiderSearch.items.every((row) => row.sourceId !== matterBound.sourceId)).toBe(true)
    await expect(call(status, s.outsider.token, { firmId: s.firmId, sourceId: matterBound.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(call(status, s.foreign.token, { firmId: s.otherFirm, sourceId: privileged.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("404s intern inject and missing classification", async () => {
    const s = await seed()
    await expect(
      call(inject, s.intern.token, {
        firmId: s.firmId,
        kind: "paste",
        title: "Intern note",
        sourceType: "notes",
        classification: "internal",
        text: "Intern must not inject.",
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      call(inject, s.partner.token, {
        firmId: s.firmId,
        kind: "paste",
        title: "Unlabelled",
        sourceType: "notes",
        text: "Missing label is refused.",
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_query" })
  })

  it("never lowers classification on reindex after the source label is reduced in storage", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Raised DNA",
      sourceType: "drafting_dna",
      classification: "privileged",
      text: "Privileged drafting bank for affidavits.",
    })
    await adminDb().collection("knowledge_sources").doc(injected.sourceId).update({ classification: "internal" })
    const rebuilt = await call(reindex, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    expect(rebuilt.classification).toBe("privileged")
    const stored = await adminDb().collection("knowledge_sources").doc(injected.sourceId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("F09: injectSource same-key replay is redacted after clearance drop or membership removal", async () => {
    const s = await seed()
    const key = randomUUID()
    const body = {
      kind: "paste",
      title: "Replay DNA",
      sourceType: "notes",
      classification: "confidential",
      matterId: s.matterId,
      text: "Confidential replay corpus about section 497 bail.",
    }
    const first = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/knowledge/injectSource", body, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("confidential")
    expect(first.headers["cache-control"]).toBe("no-store")
    const replay = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/knowledge/injectSource", body, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true, matterId: s.matterId, classification: "confidential" })
    expect(JSON.stringify(replay.body)).not.toContain("497 bail")
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await routerCall(loweredToken, s.firmId, "POST", "/api/d5/knowledge/injectSource", body, key)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("497 bail")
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
    const removed = await routerCall(restoredToken, s.firmId, "POST", "/api/d5/knowledge/injectSource", body, key)
    expect(removed.status).toBe(404)
    expect((removed.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(removed.body)).not.toContain("497 bail")
  })

  it("knowledge routes send Cache-Control no-store", async () => {
    const s = await seed()
    for (const [method, path, data] of [
      ["GET", "/api/d5/knowledge/listSources", { limit: "5" }],
      ["GET", "/api/d5/knowledge/searchKnowledge", { q: "bail" }],
    ] as const) {
      const out = await routerCall(s.partner.token, s.firmId, method, path, data)
      expect(out.headers["cache-control"], path).toBe("no-store")
    }
  })

  it("404s intern and client getInjectionStatus (HIGH-1)", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Status DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Synthetic status corpus.",
    })
    await expect(call(status, s.intern.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(call(status, s.client.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("404s associate and clerk inject and reindex (MED-3)", async () => {
    const s = await seed()
    const body = {
      firmId: s.firmId,
      kind: "paste",
      title: "Staff note",
      sourceType: "notes",
      classification: "internal",
      text: "Associates must not inject.",
    }
    await expect(call(inject, s.associate.token, body)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(inject, s.clerk.token, body)).rejects.toMatchObject({ status: 404, code: "not_found" })
    const injected = await call(inject, s.partner.token, body)
    await expect(call(reindex, s.associate.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(call(reindex, s.clerk.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("404s inject when computed label exceeds partner clearance (K05)", async () => {
    const s = await seed()
    await expect(
      call(inject, s.limitedPartner.token, {
        firmId: s.firmId,
        kind: "paste",
        title: "Too high",
        sourceType: "notes",
        classification: "privileged",
        text: "Privileged corpus the internal partner cannot hold.",
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("omits chunks after the parent source is upgraded (HIGH-2)", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Confidential DNA",
      sourceType: "notes",
      classification: "confidential",
      text: "Confidential habeas notes for the associate.",
    })
    const before = await call(search, s.associate.token, { firmId: s.firmId, q: "habeas" })
    expect(before.items.some((row) => row.sourceId === injected.sourceId)).toBe(true)
    await adminDb().collection("knowledge_sources").doc(injected.sourceId).update({ classification: "privileged" })
    const after = await call(search, s.associate.token, { firmId: s.firmId, q: "habeas" })
    expect(after.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
  })

  it("fails closed on missing scope and treats inactive membership as non-member", async () => {
    const s = await seed()
    const firmWide = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "No scope later",
      sourceType: "notes",
      classification: "internal",
      text: "Firm-wide corpus about affidavits.",
    })
    await adminDb().collection("knowledge_sources").doc(firmWide.sourceId).update({ scope: "unknown" })
    const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "40" })
    expect(listed.items.every((row) => row.sourceId !== firmWide.sourceId)).toBe(true)
    const scopedOut = await call(search, s.partner.token, { firmId: s.firmId, q: "affidavits" })
    expect(scopedOut.items.every((row) => row.sourceId !== firmWide.sourceId)).toBe(true)
    const matterBound = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Matter notes",
      sourceType: "notes",
      classification: "confidential",
      matterId: s.matterId,
      scope: "matter",
      text: "Matter-bound remanding notes.",
    })
    const before = await call(search, s.associate.token, { firmId: s.firmId, q: "remanding" })
    expect(before.items.some((row) => row.sourceId === matterBound.sourceId)).toBe(true)
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: false })
    const after = await call(search, s.associate.token, { firmId: s.firmId, q: "remanding" })
    expect(after.items.every((row) => row.sourceId !== matterBound.sourceId)).toBe(true)
  })

  it("lists newest first and honours parsePage limit", async () => {
    const s = await seed()
    const first = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Older DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Older corpus.",
    })
    const second = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Newer DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Newer corpus.",
    })
    await adminDb().collection("knowledge_sources").doc(first.sourceId).update({ createdAt: Timestamp.fromMillis(1_000) })
    await adminDb().collection("knowledge_sources").doc(second.sourceId).update({ createdAt: Timestamp.fromMillis(2_000) })
    const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "1" })
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]?.sourceId).toBe(second.sourceId)
    expect(listed.items[0]?.sourceId).not.toBe(first.sourceId)
  })

  it("404s reindex when a stored chunk is unlabelled (MED-1)", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Labelled DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Synthetic labelled corpus for reindex.",
    })
    const stored = await adminDb().collection("knowledge_sources").doc(injected.sourceId).get()
    const chunkId = (stored.data()?.chunkIds as string[])[0]
    expect(chunkId).toBeTruthy()
    await adminDb().collection("knowledge_chunks").doc(chunkId).update({ classification: FieldValue.delete() })
    await expect(call(reindex, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const after = await adminDb().collection("knowledge_sources").doc(injected.sourceId).get()
    expect(after.data()?.status).toBe("ready")
  })

  it("marks the source failed when indexSource throws after the indexing transaction", async () => {
    const s = await seed()
    vi.spyOn(indexWrite, "writeChunks").mockRejectedValueOnce(new Error("synthetic index boom"))
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Boom DNA",
      sourceType: "notes",
      classification: "internal",
      text: "This index must fail closed.",
    })
    expect(injected.status).toBe("failed")
    expect(injected.chunkCount).toBe(0)
    const stored = await adminDb().collection("knowledge_sources").doc(injected.sourceId).get()
    expect(stored.data()?.status).toBe("failed")
    expect(stored.data()?.error).toContain("synthetic index boom")
  })

  async function seedDraft(
    s: Awaited<ReturnType<typeof seed>>,
    body: string,
    classification: string
  ): Promise<string> {
    const draftId = uniq("kn-draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        documentTypeId: "bail_application",
        title: "Synthetic knowledge draft",
        classification,
        status: "draft",
        currentVersion: 1,
        currentBodySha256: "synthetic",
        locked: false,
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({
        firmId: s.firmId,
        draftId,
        matterId: s.matterId,
        version: 1,
        body,
        bodySha256: "synthetic",
        kind: "autosave",
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
        classification,
      })
    return draftId
  }

  it("omits draft-kind hits after the live draft is upgraded without reindex (MED-R2-1)", async () => {
    const s = await seed()
    const draftId = await seedDraft(
      s,
      "Confidential mandamusliveupgrade notes from the selected draft.",
      "confidential"
    )
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "draft",
      title: "Draft DNA",
      sourceType: "draft",
      classification: "confidential",
      draftId,
      matterId: s.matterId,
      scope: "matter",
    })
    expect(injected.status).toBe("ready")
    const before = await call(search, s.associate.token, { firmId: s.firmId, q: "mandamusliveupgrade" })
    expect(before.items.some((row) => row.sourceId === injected.sourceId)).toBe(true)
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: injected.sourceId })).resolves.toMatchObject({
      sourceId: injected.sourceId,
      status: "ready",
    })
    await adminDb().collection("drafts").doc(draftId).update({ classification: "privileged" })
    const after = await call(search, s.associate.token, { firmId: s.firmId, q: "mandamusliveupgrade" })
    expect(after.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    expect(after.items).toHaveLength(0)
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const listed = await call(list, s.associate.token, { firmId: s.firmId, limit: "40" })
    expect(listed.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    const partnerStatus = await call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    expect(partnerStatus.classification).toBe("privileged")
    const partnerList = await call(list, s.partner.token, { firmId: s.firmId, limit: "40" })
    const listedRow = partnerList.items.find((row) => row.sourceId === injected.sourceId)
    expect(listedRow?.classification).toBe("privileged")
  })

  it("fails closed when a draft-kind source's live draft is missing or unlabelled", async () => {
    const s = await seed()
    const missingId = await seedDraft(s, "Synthetic missingdraftcorpus notes for fail-closed.", "confidential")
    const missing = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "draft",
      title: "Missing draft DNA",
      sourceType: "draft",
      classification: "confidential",
      draftId: missingId,
      matterId: s.matterId,
      scope: "matter",
    })
    await adminDb().collection("drafts").doc(missingId).delete()
    const missingSearch = await call(search, s.associate.token, { firmId: s.firmId, q: "missingdraftcorpus" })
    expect(missingSearch.items.every((row) => row.sourceId !== missing.sourceId)).toBe(true)
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: missing.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const unlabelledId = await seedDraft(s, "Synthetic unlabelleddraftcorpus notes for fail-closed.", "confidential")
    const unlabelled = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "draft",
      title: "Unlabelled draft DNA",
      sourceType: "draft",
      classification: "confidential",
      draftId: unlabelledId,
      matterId: s.matterId,
      scope: "matter",
    })
    await adminDb().collection("drafts").doc(unlabelledId).update({ classification: FieldValue.delete() })
    const unlabelledSearch = await call(search, s.associate.token, { firmId: s.firmId, q: "unlabelleddraftcorpus" })
    expect(unlabelledSearch.items.every((row) => row.sourceId !== unlabelled.sourceId)).toBe(true)
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: unlabelled.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("fails closed when the live draft belongs to another firm", async () => {
    const s = await seed()
    const draftId = await seedDraft(s, "Synthetic crossfirmdraftcorpus notes for fail-closed.", "confidential")
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "draft",
      title: "Cross-firm draft DNA",
      sourceType: "draft",
      classification: "confidential",
      draftId,
      matterId: s.matterId,
      scope: "matter",
    })
    await adminDb().collection("drafts").doc(draftId).update({ firmId: s.otherFirm })
    const found = await call(search, s.partner.token, { firmId: s.firmId, q: "crossfirmdraftcorpus" })
    expect(found.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "40" })
    expect(listed.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    await expect(call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("fails closed when source kind is absent, empty, or unknown (LOW-R4-1)", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Kind DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Synthetic unknownkindcorpus about affidavits.",
    })
    for (const kind of [FieldValue.delete(), "", "url"]) {
      await adminDb().collection("knowledge_sources").doc(injected.sourceId).update({ kind })
      const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "40" })
      expect(listed.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
      const found = await call(search, s.partner.token, { firmId: s.firmId, q: "unknownkindcorpus" })
      expect(found.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
      await expect(call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      })
    }
  })

  it("folds the live matter label into getInjectionStatus", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Matter fold DNA",
      sourceType: "notes",
      classification: "confidential",
      matterId: s.matterId,
      scope: "matter",
      text: "Synthetic matterfoldstatuscorpus about affidavits.",
    })
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    const partnerStatus = await call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    expect(partnerStatus.classification).toBe("privileged")
    await expect(call(status, s.associate.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("denies a firm-scope source whose matterId field is absent (LOW-1)", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Firm DNA",
      sourceType: "notes",
      classification: "internal",
      text: "Firm-wide absentmatteridcorpus about affidavits.",
    })
    await adminDb().collection("knowledge_sources").doc(injected.sourceId).update({ matterId: FieldValue.delete() })
    const listed = await call(list, s.partner.token, { firmId: s.firmId, limit: "40" })
    expect(listed.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    const found = await call(search, s.partner.token, { firmId: s.firmId, q: "absentmatteridcorpus" })
    expect(found.items.every((row) => row.sourceId !== injected.sourceId)).toBe(true)
    await expect(call(status, s.partner.token, { firmId: s.firmId, sourceId: injected.sourceId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("K18: confidential partner reindexing privileged chunks is 404", async () => {
    const s = await seed()
    const confidentialPartner = await mintIdToken({ firmId: s.firmId, role: "partner", clearanceLevel: "confidential" })
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Privileged chunks",
      sourceType: "notes",
      classification: "privileged",
      text: "Privileged reindex floor corpus about habeas.",
    })
    await adminDb().collection("knowledge_sources").doc(injected.sourceId).update({ classification: "confidential" })
    await expect(
      call(reindex, confidentialPartner.token, { firmId: s.firmId, sourceId: injected.sourceId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("F09: reindexKnowledge same-key replay is redacted after clearance drop", async () => {
    const s = await seed()
    const injected = await call(inject, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      title: "Replay reindex",
      sourceType: "notes",
      classification: "confidential",
      matterId: s.matterId,
      text: "Confidential reindex corpus about section 497 bail.",
    })
    const key = randomUUID()
    const body = { sourceId: injected.sourceId }
    const first = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/knowledge/reindexKnowledge", body, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("confidential")
    const replay = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/knowledge/reindexKnowledge", body, key)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true, classification: "confidential" })
    expect(JSON.stringify(replay.body)).not.toContain("497 bail")
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await routerCall(loweredToken, s.firmId, "POST", "/api/d5/knowledge/reindexKnowledge", body, key)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("497 bail")
  })
})
