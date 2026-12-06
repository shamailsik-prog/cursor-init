import { beforeAll, describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES, providerKeysPresent } from "@/platform/p1/providerKeyGuard"
import { adminDb } from "../src/admin"
import { idempotencyDocId } from "../src/http/idempotency"
import { ROUTES, createRouter } from "../src/http/router"
import { ApiError, viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

/**
 * E2E-API-004 over the HTTP api: role and clearance matrix, foreign firm, retired documents,
 * the audit row, and a stable content hash. Synthetic ids only.
 */

const exportMatter = viaApi<{
  schema: string
  kind: string
  contentHash: string
  documents: { documentId: string; contentHash: string; classification: string }[]
  filingPackage: { packageId: string; citedRefs: string[] } | null
  matter: { title: string }
}>("generateExport")

type User = { uid: string; token: string }

function doc(firmId: string, matterId: string, id: string, over: Record<string, unknown> = {}) {
  return {
    firmId,
    matterId,
    contentHash: `hash-${id}`,
    sourceChannel: "web",
    classification: "internal",
    storagePath: `fs://${firmId}/documents/${id}/v1`,
    isImmutable: true,
    byteSize: 12,
    mimeType: "application/pdf",
    objectVersion: 1,
    uploadedBy: "uploader-synthetic",
    objectBytesStatus: "available",
    ...over,
  }
}

async function expectCode(call: Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await call
    throw new Error(`status ${status} ${code} did not refuse`)
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status, code })
  }
}

async function exportRows(actorId?: string) {
  const snap = await adminDb().collection("audit_log").where("action", "==", "matter.export").get()
  return snap.docs.map((row) => row.data()).filter((row) => actorId === undefined || row.actorId === actorId)
}

describe.skipIf(!EMULATORS)("POST /api/d3/vault/generateExport", () => {
  const firmId = uniq("firm")
  const otherFirm = uniq("firm")
  const clientId = uniq("client")
  const prMatter = uniq("matter")
  const internalMatter = uniq("matter")
  const privilegedMatter = uniq("matter")
  const brokenMatter = uniq("matter")
  let lawyer: User
  let associate: User
  let clerk: User
  let intern: User
  let client: User
  let outsider: User
  let internal: User
  let privileged: User
  let foreign: User

  beforeAll(async () => {
    for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
    expect(providerKeysPresent()).toEqual([])

    const claims = (firm: string, role: string, clearanceLevel: string) => ({ firmId: firm, role, clearanceLevel })
    lawyer = await mintIdToken(claims(firmId, "partner", "privileged-restricted"))
    associate = await mintIdToken(claims(firmId, "associate", "privileged-restricted"))
    clerk = await mintIdToken(claims(firmId, "clerk", "internal"))
    intern = await mintIdToken(claims(firmId, "intern", "internal"))
    client = await mintIdToken(claims(firmId, "client", "internal"))
    outsider = await mintIdToken(claims(firmId, "partner", "privileged-restricted"))
    internal = await mintIdToken(claims(firmId, "partner", "internal"))
    privileged = await mintIdToken(claims(firmId, "partner", "privileged"))
    foreign = await mintIdToken(claims(otherFirm, "partner", "privileged-restricted"))

    await adminDb().collection("firms").doc(firmId).set({ name: "Export Chambers", plan: "chambers" })
    await adminDb().collection("firms").doc(otherFirm).set({ name: "Other Chambers", plan: "chambers" })

    const matter = (id: string, classification: string, title: string) =>
      adminDb().collection("matters").doc(id).set({
        firmId,
        clientId,
        title,
        classification,
        matterNo: "NHS/2026/0001",
        stage: "pre_filing",
        status: "live",
        courtId: "SHC",
        caseNumber: null,
        caseNumberStatus: "pending",
        conflictCheckId: null,
        createdBy: lawyer.uid,
      })
    await matter(prMatter, "privileged-restricted", "Recovery suit")
    await matter(internalMatter, "internal", "Internal note")
    await matter(privilegedMatter, "privileged", "Privileged note")
    await matter(brokenMatter, "internal", "Broken file")

    const member = (matterId: string, uid: string, classification: string) =>
      adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
        firmId,
        matterId,
        userId: uid,
        addedBy: lawyer.uid,
        classification,
      })
    await member(prMatter, lawyer.uid, "privileged-restricted")
    await member(prMatter, associate.uid, "privileged-restricted")
    await member(prMatter, internal.uid, "internal")
    await member(prMatter, privileged.uid, "privileged")
    await member(internalMatter, internal.uid, "internal")
    await member(internalMatter, clerk.uid, "internal")
    await member(internalMatter, intern.uid, "internal")
    await member(internalMatter, client.uid, "internal")
    await member(privilegedMatter, privileged.uid, "privileged")
    await member(brokenMatter, lawyer.uid, "internal")

    const put = (matterId: string, id: string, over: Record<string, unknown> = {}) =>
      adminDb().collection("documents").doc(id).set(doc(firmId, matterId, id, over))
    await put(prMatter, `${prMatter}-live`, { classification: "internal", contentHash: "hash-pr-matter-live" })
    await put(prMatter, `${prMatter}-restricted`, { classification: "privileged-restricted", contentHash: "hash-pr-matter-restricted" })
    await put(prMatter, `${prMatter}-deleted`, { classification: "internal", contentHash: "hash-pr-matter-deleted", deleted: true })
    await put(prMatter, `${prMatter}-tomb`, { classification: "internal", contentHash: "hash-pr-matter-tomb", tombstoned: true })
    await adminDb().collection("documents").doc(`${prMatter}-retired-broken`).set({ firmId, matterId: prMatter, deleted: true })
    await put(internalMatter, `${internalMatter}-live`, { contentHash: "hash-internal-live" })
    await put(internalMatter, `${internalMatter}-restricted`, {
      classification: "privileged-restricted",
      contentHash: "hash-internal-restricted",
    })
    await put(privilegedMatter, `${privilegedMatter}-live`, { classification: "privileged", contentHash: "hash-privileged-live" })
    await put(privilegedMatter, `${privilegedMatter}-restricted`, {
      classification: "privileged-restricted",
      contentHash: "hash-privileged-restricted-doc",
    })
    await adminDb().collection("documents").doc(`${brokenMatter}-bad`).set({ firmId, matterId: brokenMatter, classification: "internal" })

    await adminDb().collection("filing_packages").doc(`${internalMatter}-pkg`).set({
      firmId,
      matterId: internalMatter,
      draftId: uniq("draft"),
      classification: "internal",
      status: "approved",
      citationStatus: "OK",
      temporalAllOk: true,
      draftBodySha256: "abc123",
      citedRefs: ["z-ref", "a-ref"],
      createdBy: lawyer.uid,
      createdAt: 1,
      approvedBy: lawyer.uid,
      approvalReason: null,
    })
    await adminDb().collection("filing_packages").doc(`${internalMatter}-foreign-pkg`).set({
      firmId: otherFirm,
      matterId: internalMatter,
      draftId: "draft-foreign",
      classification: "internal",
      status: "approved",
      citationStatus: "OK",
      temporalAllOk: true,
    })
    await adminDb().collection("filing_packages").doc(`${internalMatter}-high-pkg`).set({
      firmId,
      matterId: internalMatter,
      classification: "privileged-restricted",
    })
    await adminDb().collection("filing_packages").doc(`${internalMatter}-bad-pkg`).set({
      firmId,
      matterId: internalMatter,
      classification: "internal",
    })
  })

  const call = (user: User, matterId: string, extra: Record<string, unknown> = {}) =>
    exportMatter({ token: user.token, data: { firmId, matterId, kind: "record", ...extra } } as never)

  it("refuses a missing token with 401 and writes a deny audit row", async () => {
    const before = (await exportRows("anonymous")).filter((row) => row.reason === "missing_token").length
    await expectCode(exportMatter({ token: null, data: { firmId, matterId: prMatter, kind: "record" } } as never), 401, "missing_token")
    const after = (await exportRows("anonymous")).filter((row) => row.reason === "missing_token")
    expect(after.length).toBe(before + 1)
    expect(after.at(-1)).toMatchObject({ action: "matter.export", decision: "deny", reason: "missing_token", actorId: "anonymous" })
  })

  it("returns 400 invalid_query for a bad kind, a missing matter id, and a package with no package id", async () => {
    await expectCode(exportMatter({ token: lawyer.token, data: { firmId, matterId: prMatter, kind: "bundle" } } as never), 400, "invalid_query")
    await expectCode(exportMatter({ token: lawyer.token, data: { firmId, kind: "record" } } as never), 400, "invalid_query")
    await expectCode(exportMatter({ token: lawyer.token, data: { firmId, matterId: prMatter, kind: "package" } } as never), 400, "invalid_query")
  })

  it("exports the privileged-restricted record for a partner, omits retired rows, and writes one allow row per call", async () => {
    const before = await exportRows(lawyer.uid)
    const first = await call(lawyer, prMatter)
    const second = await call(lawyer, prMatter)
    expect(first.schema).toBe("sikander.matter-export.v1")
    expect(first.kind).toBe("record")
    expect(first.matter.title).toBe("Recovery suit")
    expect(first.filingPackage).toBeNull()
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(second.contentHash).toBe(first.contentHash)
    const hashes = first.documents.map((item) => item.contentHash)
    expect(hashes).toContain("hash-pr-matter-live")
    expect(hashes).toContain("hash-pr-matter-restricted")
    const text = JSON.stringify(first)
    expect(text).not.toContain("hash-pr-matter-deleted")
    expect(text).not.toContain("hash-pr-matter-tomb")
    expect(text).not.toContain(`${prMatter}-retired-broken`)
    expect(text).not.toContain("fs://")
    expect(text).not.toContain("exportedAt")
    const rows = await exportRows(lawyer.uid)
    const allows = (list: { decision?: unknown; target?: unknown; reason?: unknown }[]) =>
      list.filter((row) => row.decision === "allow" && row.target === `matters/${prMatter}` && row.reason === "ok")
    expect(rows.length).toBe(before.length + 2)
    expect(allows(rows).length).toBe(allows(before).length + 2)
    expect(allows(rows).at(-1)).toMatchObject({
      action: "matter.export",
      decision: "allow",
      reason: "ok",
      firmId,
      actorId: lawyer.uid,
      target: `matters/${prMatter}`,
      classification: "privileged-restricted",
      exportKind: "record",
      counts: { documents: 2, matters: 1 },
    })
  })

  it("rebuilds a same-key export, writes a second allow row, and stores a digest", async () => {
    const key = "44444444-4444-4444-8444-444444444444"
    const once = () =>
      exportMatter({
        token: associate.token,
        data: { firmId, matterId: prMatter, kind: "record" },
        headers: { "idempotency-key": key },
      } as never)
    const before = (await exportRows(associate.uid)).filter((row) => row.decision === "allow").length
    const first = await once()
    const second = await once()
    expect(second.contentHash).toBe(first.contentHash)
    expect((await exportRows(associate.uid)).filter((row) => row.decision === "allow").length).toBe(before + 2)
    const stored = (await adminDb().collection("idempotency_keys").doc(idempotencyDocId(firmId, key)).get()).data()
    const text = JSON.stringify(stored)
    expect(text.length).toBeLessThan(4096)
    expect(text).not.toContain("Recovery suit")
    expect(text).not.toContain("hash-pr-matter-restricted")
    expect(stored?.uid).toBe(associate.uid)
    expect(stored?.route).toContain("generateExport")
    expect(typeof stored?.requestHash).toBe("string")
    expect(stored?.response?.body).toMatchObject({ documentCount: 2, contentHash: first.contentHash, kind: "record" })
    expect(stored?.response?.body?.documents).toBeUndefined()
  })

  it("lets an internal partner and a clerk export an internal matter, and omits a privileged-restricted document", async () => {
    const partner = await call(internal, internalMatter)
    const clerkBody = await call(clerk, internalMatter)
    expect(clerkBody.contentHash).toBe(partner.contentHash)
    const text = JSON.stringify(partner)
    expect(text).toContain("hash-internal-live")
    expect(text).not.toContain("hash-internal-restricted")
  })

  it("lets a privileged partner export a privileged matter and omits a privileged-restricted document", async () => {
    const body = await call(privileged, privilegedMatter)
    const text = JSON.stringify(body)
    expect(text).toContain("hash-privileged-live")
    expect(text).not.toContain("hash-privileged-restricted-doc")
  })

  it("refuses a matter above the caller's clearance with 403 clearance", async () => {
    await expectCode(call(internal, prMatter), 403, "clearance")
    await expectCode(call(privileged, prMatter), 403, "clearance")
    const denies = (await exportRows(internal.uid)).filter(
      (row) => row.decision === "deny" && row.reason === "clearance" && row.target === `matters/${prMatter}`
    )
    expect(denies.length).toBeGreaterThan(0)
    expect(denies[0]).toMatchObject({
      classification: "privileged-restricted",
      exportKind: "record",
      counts: { documents: 0, matters: 1 },
    })
  })

  it("refuses an intern, a client and a non-member", async () => {
    await expectCode(call(intern, internalMatter), 403, "role_not_permitted")
    await expectCode(call(client, internalMatter), 403, "client_denied")
    await expectCode(call(outsider, prMatter), 403, "not_member")
  })

  it("returns 404 not_found for another firm and for an unknown matter, with no title in the body", async () => {
    await expectCode(
      exportMatter({ token: foreign.token, data: { firmId: otherFirm, matterId: prMatter, kind: "record" } } as never),
      404,
      "not_found"
    )
    await expectCode(call(lawyer, uniq("missing")), 404, "not_found")

    const router = createRouter(ROUTES)
    const { res, out } = mockRes()
    await router(
      {
        method: "POST",
        path: "/api/d3/vault/generateExport",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${foreign.token}`,
          "x-firm-id": otherFirm,
          "idempotency-key": "55555555-5555-4555-8555-555555555555",
          "x-forwarded-for": "198.51.100.40",
        },
        body: { matterId: prMatter, kind: "record" },
        rawBody: Buffer.from(JSON.stringify({ matterId: prMatter, kind: "record" })),
        ip: "127.0.0.1",
      } as never,
      res as never
    )
    expect(out.status).toBe(404)
    expect(out.body).toEqual({ error: { code: "not_found" } })
    expect(JSON.stringify(out.body)).not.toContain("Recovery suit")
    expect(JSON.stringify(out.body)).not.toContain(prMatter)
  })

  it("exports a named package, and refuses a foreign, over-cleared or malformed package", async () => {
    const first = await exportMatter({
      token: internal.token,
      data: { firmId, matterId: internalMatter, kind: "package", packageId: `${internalMatter}-pkg` },
    } as never)
    const second = await exportMatter({
      token: internal.token,
      data: { firmId, matterId: internalMatter, kind: "package", packageId: `${internalMatter}-pkg` },
    } as never)
    expect(first.kind).toBe("package")
    expect(first.filingPackage?.packageId).toBe(`${internalMatter}-pkg`)
    expect(first.filingPackage?.citedRefs).toEqual(["a-ref", "z-ref"])
    const packageRows = (await exportRows(internal.uid)).filter(
      (row) => row.decision === "allow" && row.exportKind === "package" && row.target === `matters/${internalMatter}`
    )
    expect(packageRows.length).toBeGreaterThan(0)
    expect(packageRows[0]).toMatchObject({
      classification: "internal",
      exportKind: "package",
      counts: { documents: 1, matters: 1 },
    })
    expect(second.contentHash).toBe(first.contentHash)
    expect(first.contentHash).not.toBe((await call(internal, internalMatter)).contentHash)
    await expectCode(
      exportMatter({
        token: internal.token,
        data: { firmId, matterId: internalMatter, kind: "package", packageId: `${internalMatter}-foreign-pkg` },
      } as never),
      404,
      "not_found"
    )
    await expectCode(
      exportMatter({
        token: internal.token,
        data: { firmId, matterId: internalMatter, kind: "package", packageId: `${internalMatter}-high-pkg` },
      } as never),
      403,
      "clearance"
    )
    await expectCode(
      exportMatter({
        token: internal.token,
        data: { firmId, matterId: internalMatter, kind: "package", packageId: `${internalMatter}-bad-pkg` },
      } as never),
      409,
      "package_malformed"
    )
  })

  it("refuses a live malformed document with 409 document_malformed", async () => {
    await expectCode(call(lawyer, brokenMatter), 409, "document_malformed")
  })

  async function postRecord(user: User, matterId: string, key: string) {
    const router = createRouter(ROUTES)
    const { res, out } = mockRes()
    const body = { matterId, kind: "record" }
    await router(
      {
        method: "POST",
        path: "/api/d3/vault/generateExport",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${user.token}`,
          "x-firm-id": firmId,
          "idempotency-key": key,
          "x-forwarded-for": "198.51.100.41",
        },
        body,
        rawBody: Buffer.from(JSON.stringify(body)),
        ip: "127.0.0.1",
      } as never,
      res as never
    )
    return out
  }

  it("refuses a same-key replay after membership is revoked and writes a deny row", async () => {
    const user = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      clientId,
      title: "Privileged filing title",
      classification: "privileged-restricted",
      matterNo: "NHS/2026/0002",
      stage: "pre_filing",
      status: "live",
      courtId: "SHC",
      caseNumber: null,
      caseNumberStatus: "pending",
      conflictCheckId: null,
      createdBy: user.uid,
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${user.uid}`).set({
      firmId,
      matterId,
      userId: user.uid,
      addedBy: user.uid,
      classification: "privileged-restricted",
    })
    await adminDb()
      .collection("documents")
      .doc(`${matterId}-restricted`)
      .set(doc(firmId, matterId, `${matterId}-restricted`, { classification: "privileged-restricted", contentHash: "hash-replay-restricted" }))
    const key = "a1111111-1111-4111-8111-111111111111"
    const first = await postRecord(user, matterId, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Privileged filing title")
    expect(JSON.stringify(first.body)).toContain("hash-replay-restricted")
    await adminDb().collection("matter_members").doc(`${matterId}_${user.uid}`).delete()
    const second = await postRecord(user, matterId, key)
    expect(second.status).toBe(403)
    expect(second.body).toEqual({ error: { code: "not_member" } })
    const leaked = JSON.stringify(second.body)
    expect(leaked).not.toContain("Privileged filing title")
    expect(leaked).not.toContain("hash-replay-restricted")
    const denies = (await exportRows(user.uid)).filter((row) => row.decision === "deny" && row.reason === "not_member")
    expect(denies.length).toBeGreaterThan(0)
    expect(denies[0]).toMatchObject({ action: "matter.export", target: `matters/${matterId}`, exportKind: "record" })
  })

  it("refuses a same-key replay after clearance is downgraded and writes a deny row", async () => {
    const user = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      clientId,
      title: "Downgrade filing title",
      classification: "privileged-restricted",
      matterNo: "NHS/2026/0003",
      stage: "pre_filing",
      status: "live",
      courtId: "SHC",
      caseNumber: null,
      caseNumberStatus: "pending",
      conflictCheckId: null,
      createdBy: user.uid,
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${user.uid}`).set({
      firmId,
      matterId,
      userId: user.uid,
      addedBy: user.uid,
      classification: "privileged-restricted",
    })
    const key = "a2222222-2222-4222-8222-222222222222"
    const first = await postRecord(user, matterId, key)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Downgrade filing title")
    await adminDb().collection("users").doc(user.uid).update({ clearanceLevel: "internal" })
    const second = await postRecord(user, matterId, key)
    expect(second.status).toBe(403)
    expect(second.body).toEqual({ error: { code: "clearance" } })
    expect(JSON.stringify(second.body)).not.toContain("Downgrade filing title")
    const denies = (await exportRows(user.uid)).filter((row) => row.decision === "deny" && row.reason === "clearance")
    expect(denies.length).toBeGreaterThan(0)
    expect(denies[0]).toMatchObject({
      classification: "privileged-restricted",
      exportKind: "record",
      counts: { documents: 0, matters: 1 },
    })
  })

  it("rebuilds a same-key export after a document is deleted and writes a second allow row", async () => {
    const user = await mintIdToken({ firmId, role: "partner", clearanceLevel: "internal" })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      clientId,
      title: "Deletion filing title",
      classification: "internal",
      matterNo: "NHS/2026/0004",
      stage: "pre_filing",
      status: "live",
      courtId: "SHC",
      caseNumber: null,
      caseNumberStatus: "pending",
      conflictCheckId: null,
      createdBy: user.uid,
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${user.uid}`).set({
      firmId,
      matterId,
      userId: user.uid,
      addedBy: user.uid,
      classification: "internal",
    })
    const docId = `${matterId}-live`
    await adminDb().collection("documents").doc(docId).set(doc(firmId, matterId, docId, { contentHash: "hash-replay-deleted-later" }))
    const key = "a3333333-3333-4333-8333-333333333333"
    const before = (await exportRows(user.uid)).filter((row) => row.decision === "allow").length
    const first = await postRecord(user, matterId, key)
    expect(first.status).toBe(200)
    const firstBody = first.body as { contentHash: string }
    expect(JSON.stringify(first.body)).toContain("hash-replay-deleted-later")
    await adminDb().collection("documents").doc(docId).update({ deleted: true })
    const second = await postRecord(user, matterId, key)
    expect(second.status).toBe(200)
    const secondBody = second.body as { contentHash: string; documents: unknown[] }
    expect(JSON.stringify(second.body)).not.toContain("hash-replay-deleted-later")
    expect(secondBody.documents).toEqual([])
    expect(secondBody.contentHash).not.toBe(firstBody.contentHash)
    expect((await exportRows(user.uid)).filter((row) => row.decision === "allow").length).toBe(before + 2)
  })

  it("returns every document past the first page, and 409 export_limit above 2000", async () => {
    const user = await mintIdToken({ firmId, role: "partner", clearanceLevel: "internal" })
    const pageMatter = uniq("matter")
    const capMatter = uniq("matter")
    const seedMatter = async (matterId: string, title: string) => {
      await adminDb().collection("matters").doc(matterId).set({
        firmId,
        clientId,
        title,
        classification: "internal",
        matterNo: "NHS/2026/0005",
        stage: "pre_filing",
        status: "live",
        courtId: "SHC",
        caseNumber: null,
        caseNumberStatus: "pending",
        conflictCheckId: null,
        createdBy: user.uid,
      })
      await adminDb().collection("matter_members").doc(`${matterId}_${user.uid}`).set({
        firmId,
        matterId,
        userId: user.uid,
        addedBy: user.uid,
        classification: "internal",
      })
    }
    const seedDocs = async (matterId: string, count: number) => {
      let batch = adminDb().batch()
      let pending = 0
      for (let i = 0; i < count; i++) {
        const id = `${matterId}-${String(i).padStart(4, "0")}`
        batch.set(adminDb().collection("documents").doc(id), doc(firmId, matterId, id, { contentHash: `DOCHASH-${id}` }))
        pending += 1
        if (pending === 500) {
          await batch.commit()
          batch = adminDb().batch()
          pending = 0
        }
      }
      if (pending > 0) await batch.commit()
    }
    await seedMatter(pageMatter, "Page filing title")
    await seedDocs(pageMatter, 101)
    const page = await postRecord(user, pageMatter, "a6666666-6666-4666-8666-666666666666")
    expect(page.status).toBe(200)
    const pageBody = page.body as { documents: { documentId: string }[] }
    const ids = pageBody.documents.map((item) => item.documentId)
    expect(new Set(ids).size).toBe(101)
    expect(ids).toContain(`${pageMatter}-0100`)
    expect(ids[0]).toBe(`${pageMatter}-0000`)
    expect(ids[100]).toBe(`${pageMatter}-0100`)

    await seedMatter(capMatter, "Cap filing title")
    await seedDocs(capMatter, 2000)
    const key = "a4444444-4444-4444-8444-444444444444"
    const capped = await postRecord(user, capMatter, key)
    expect(capped.status).toBe(200)
    const cappedBody = capped.body as { documents: unknown[]; contentHash: string }
    expect(cappedBody.documents).toHaveLength(2000)
    const stored = (await adminDb().collection("idempotency_keys").doc(idempotencyDocId(firmId, key)).get()).data()
    const storedText = JSON.stringify(stored)
    expect(storedText.length).toBeLessThan(4096)
    expect(storedText).not.toContain("DOCHASH-")
    expect(storedText).not.toContain("Cap filing title")
    expect(stored?.response?.body).toMatchObject({ documentCount: 2000, matterCount: 1, contentHash: cappedBody.contentHash })
    expect(stored?.response?.body?.documents).toBeUndefined()

    await adminDb()
      .collection("documents")
      .doc(`${capMatter}-2000`)
      .set(doc(firmId, capMatter, `${capMatter}-2000`, { contentHash: "DOCHASH-over" }))
    const over = await postRecord(user, capMatter, "a5555555-5555-4555-8555-555555555555")
    expect(over.status).toBe(409)
    expect(over.body).toEqual({ error: { code: "export_limit" } })
  }, 120_000)
})
