import { beforeAll, describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES, providerKeysPresent } from "@/platform/p1/providerKeyGuard"
import { adminDb } from "../src/admin"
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
    })
  })

  it("replays one idempotency key as the same export and does not write a second allow row", async () => {
    const key = "44444444-4444-4444-8444-444444444444"
    const once = () =>
      exportMatter({
        token: associate.token,
        data: { firmId, matterId: prMatter, kind: "record" },
        headers: { "idempotency-key": key },
      } as never)
    const before = (await exportRows(associate.uid)).length
    const first = await once()
    const second = await once()
    expect(second.contentHash).toBe(first.contentHash)
    expect((await exportRows(associate.uid)).length).toBe(before + 1)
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
})
