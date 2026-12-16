import { randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { newStore } from "@/platform/spine/store"
import { putImmutableDocumentObject, resetDocumentObjectStoreForTests } from "@/platform/documents/documentObjectStore"
import { adminDb } from "../src/admin"
import { ApiError, apiCall, viaApi } from "./api"

function asCall<T>(run: (call: never) => Promise<T>) {
  return (input: { token: string; data: Record<string, unknown> }) => run(apiCall(input.token, input.data))
}
import { EMULATORS, mintIdToken, uniq } from "./emu"

const KEY = randomBytes(32).toString("hex")

describe.skipIf(!EMULATORS)("document vault viewer (emulator)", () => {
  const list = asCall(viaApi<{ items: { documentId: string }[] }>("listMatterDocuments"))
  const record = asCall(viaApi<Record<string, unknown>>("getVaultRecord"))
  const save = asCall(viaApi<{ version: number; versionId: string; contentHash: string }>("saveVersion"))
  const share = asCall(viaApi<{ shared: boolean; granteeId: string }>("shareDocument"))
  const revoke = asCall(viaApi<{ revoked: boolean }>("revokeShare"))
  const label = asCall(viaApi<{ labels: string[] }>("setDocumentLabels"))

  beforeAll(() => {
    process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY ??= KEY
  })

  afterAll(() => {
    resetDocumentObjectStoreForTests()
  })

  async function seed(role: "partner" | "associate" | "clerk" | "intern" = "partner") {
    const firmId = uniq("firm")
    const matterId = uniq("matter")
    const documentId = uniq("doc")
    await adminDb().collection("firms").doc(firmId).set({ name: "Vault firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role, clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic vault matter",
      classification: "internal",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({
      firmId,
      matterId,
      userId: partner.uid,
      role: "partner",
      active: true,
    })
    const bytes = Buffer.from("%PDF-1.4 synthetic original\n", "utf8")
    const store = newStore()
    const contentHash = store.hashKey(firmId, bytes)
    const stored = await putImmutableDocumentObject({
      store,
      firmId,
      docId: documentId,
      bytes,
      contentHash,
      mimeType: "application/pdf",
    })
    const row = {
      id: documentId,
      firmId,
      matterId,
      contentHash,
      sourceChannel: "web",
      classification: "internal",
      storagePath: stored.storagePath,
      isImmutable: true,
      byteSize: bytes.length,
      mimeType: "application/pdf",
      objectVersion: 1,
      uploadedBy: partner.uid,
      objectBytesStatus: "available",
    }
    await adminDb().collection("documents").doc(documentId).set(row)
    return { firmId, matterId, documentId, partner, bytes, row }
  }

  it("saves a new version and leaves the original document row unchanged", async () => {
    const seeded = await seed()
    const before = (await adminDb().collection("documents").doc(seeded.documentId).get()).data()
    const first = await save({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        expectedVersion: 1,
        contentBase64: Buffer.from("second text").toString("base64"),
        mimeType: "text/plain",
      },
    })
    expect(first.version).toBe(2)
    const after = (await adminDb().collection("documents").doc(seeded.documentId).get()).data()
    expect(after).toEqual(before)
    expect(after?.storagePath).toBe(seeded.row.storagePath)
    expect(after?.contentHash).toBe(seeded.row.contentHash)
    expect(after?.isImmutable).toBe(true)
    const version = (await adminDb().collection("document_versions").doc(first.versionId).get()).data()
    expect(version?.storagePath).not.toBe(seeded.row.storagePath)
    expect(version?.documentId).toBe(seeded.documentId)
    const again = await save({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        expectedVersion: 2,
        contentBase64: Buffer.from("third text").toString("base64"),
        mimeType: "text/plain",
      },
    })
    expect(again.version).toBe(3)
    const same = await save({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        expectedVersion: 3,
        contentBase64: Buffer.from("third text").toString("base64"),
        mimeType: "text/plain",
      },
    })
    expect(same.version).toBe(4)
    expect(same.contentHash).toBe(again.contentHash)
    const still = (await adminDb().collection("documents").doc(seeded.documentId).get()).data()
    expect(still).toEqual(before)
  })

  it("records a view and a firm share, and refuses the wrong firm, role, and non-member", async () => {
    const seeded = await seed()
    const opened = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const wire = JSON.stringify(opened)
    expect(wire).not.toContain("storagePath")
    expect(wire).not.toContain("http://")
    expect(wire).not.toContain("https://")
    expect(opened.stream).toEqual({ path: "/api/d1/documents", query: { docId: seeded.documentId, stream: "true" } })
    const audits = await adminDb().collection("audit_log").where("target", "==", `documents/${seeded.documentId}`).get()
    expect(audits.docs.some((row) => row.data().action === "vault.view" && row.data().firmId === seeded.firmId)).toBe(true)

    const colleague = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "privileged" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${colleague.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: colleague.uid,
      active: true,
    })
    const shared = await share({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
    })
    expect(shared.shared).toBe(true)
    const labelled = await label({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, labels: ["Exhibit"], title: "Memo", filename: "memo.pdf" },
    })
    expect(labelled.labels).toEqual(["Exhibit"])
    const listed = await list({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, matterId: seeded.matterId },
    })
    expect(listed.items.some((item) => item.documentId === seeded.documentId)).toBe(true)
    const after = await adminDb().collection("audit_log").where("target", "==", `documents/${seeded.documentId}`).get()
    const actions = after.docs.map((row) => row.data().action)
    expect(actions).toContain("vault.share")
    expect(actions).toContain("vault.label")
    const revoked = await revoke({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
    })
    expect(revoked.revoked).toBe(true)
    const afterRevoke = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const shares = afterRevoke.shares as { granteeId: string }[]
    expect(shares.some((row) => row.granteeId === colleague.uid)).toBe(false)

    const otherFirm = uniq("other")
    await adminDb().collection("firms").doc(otherFirm).set({ name: "Other", plan: "internal", dataResidency: "PK" })
    const outsider = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(
      record({ token: outsider.token, data: { firmId: otherFirm, documentId: seeded.documentId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const intern = await mintIdToken({ firmId: seeded.firmId, role: "intern", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${intern.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: intern.uid,
      active: true,
    })
    await expect(
      record({ token: intern.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    ).rejects.toMatchObject({ status: 403, code: "role_not_permitted" })
    const stranger = await mintIdToken({ firmId: seeded.firmId, role: "clerk", clearanceLevel: "privileged" })
    await expect(
      share({
        token: seeded.partner.token,
        data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: stranger.uid },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      share({
        token: seeded.partner.token,
        data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: outsider.uid },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("omits a version whose label is above the caller's clearance", async () => {
    const seeded = await seed()
    await adminDb().collection("document_versions").doc(`${seeded.documentId}_9`).set({
      firmId: seeded.firmId,
      documentId: seeded.documentId,
      matterId: seeded.matterId,
      classification: "privileged-restricted",
      vaultAuthority: "server",
      version: 9,
      storagePath: "inline",
      contentBase64: Buffer.from("restricted version").toString("base64"),
      contentHash: "abc",
      byteSize: 18,
      mimeType: "text/plain",
      kind: "edit",
      note: "restricted note",
      createdBy: seeded.partner.uid,
    })
    const reader = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${reader.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: reader.uid,
      active: true,
    })
    const opened = await record({
      token: reader.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const versions = opened.versions as { version: number }[]
    expect(versions.some((version) => version.version === 9)).toBe(false)
    expect(JSON.stringify(opened)).not.toContain("restricted note")
    const partnerView = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const partnerVersions = partnerView.versions as { version: number }[]
    expect(partnerVersions.some((version) => version.version === 9)).toBe(true)
  })

  it("ignores a forged version and still accepts the next real save", async () => {
    const seeded = await seed()
    const partnerNote = "Partner-approved final"
    await adminDb().collection("document_versions").doc(`${seeded.documentId}_2`).set({
      firmId: seeded.firmId,
      documentId: seeded.documentId,
      matterId: seeded.matterId,
      classification: "internal",
      version: 2,
      storagePath: "inline",
      contentBase64: Buffer.from("forged bytes").toString("base64"),
      contentHash: "forged",
      byteSize: 12,
      mimeType: "text/plain",
      kind: "edit",
      note: partnerNote,
      createdBy: seeded.partner.uid,
    })
    const otherMatter = uniq("matter")
    await adminDb().collection("document_versions").doc(`${seeded.documentId}_3`).set({
      firmId: seeded.firmId,
      documentId: seeded.documentId,
      matterId: otherMatter,
      classification: "internal",
      vaultAuthority: "server",
      version: 3,
      storagePath: "inline",
      contentBase64: Buffer.from("planted").toString("base64"),
      contentHash: "planted",
      byteSize: 7,
      mimeType: "text/plain",
      kind: "edit",
      note: "planted into a restricted document",
      createdBy: "outsider",
    })
    const opened = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const wire = JSON.stringify(opened)
    expect(wire).not.toContain(partnerNote)
    expect(wire).not.toContain("planted into a restricted document")
    const versions = opened.versions as { version: number }[]
    expect(versions.some((version) => version.version === 2 || version.version === 3)).toBe(false)
    const saved = await save({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        expectedVersion: 1,
        contentBase64: Buffer.from("real second").toString("base64"),
        mimeType: "text/plain",
      },
    })
    expect(saved.version).toBe(2)
    const replaced = (await adminDb().collection("document_versions").doc(saved.versionId).get()).data()
    expect(replaced?.vaultAuthority).toBe("server")
    expect(replaced?.note).not.toBe(partnerNote)
    const audits = await adminDb().collection("audit_log").where("target", "==", `documents/${seeded.documentId}`).get()
    expect(audits.docs.some((row) => row.data().reason === "squatter-overwrite")).toBe(true)
  })

  it("returns 409 when the save is based on a stale version", async () => {
    const seeded = await seed()
    await save({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        expectedVersion: 1,
        contentBase64: Buffer.from("v2").toString("base64"),
        mimeType: "text/plain",
      },
    })
    await expect(
      save({
        token: seeded.partner.token,
        data: {
          firmId: seeded.firmId,
          documentId: seeded.documentId,
          expectedVersion: 1,
          contentBase64: Buffer.from("also from v1").toString("base64"),
          mimeType: "text/plain",
        },
      })
    ).rejects.toMatchObject({ status: 409, code: "conflict" })
  })

  it("pages versions newest first past fifty rows", async () => {
    const seeded = await seed()
    for (let version = 2; version <= 56; version += 1) {
      await adminDb().collection("document_versions").doc(`${seeded.documentId}_${version}`).set({
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        matterId: seeded.matterId,
        classification: "internal",
        vaultAuthority: "server",
        version,
        storagePath: seeded.row.storagePath,
        contentHash: seeded.row.contentHash,
        byteSize: 1,
        mimeType: "text/plain",
        kind: "edit",
        note: `v${version}`,
        createdBy: seeded.partner.uid,
      })
    }
    await adminDb().collection("document_vault_heads").doc(seeded.documentId).set({
      firmId: seeded.firmId,
      documentId: seeded.documentId,
      matterId: seeded.matterId,
      classification: "internal",
      latest: 56,
    })
    const first = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    const page = first.versions as { version: number; kind: string }[]
    expect(page.some((version) => version.version === 56)).toBe(true)
    expect(page.some((version) => version.version === 2)).toBe(false)
    expect(page.some((version) => version.kind === "original")).toBe(true)
    expect(first.latestVersion).toBe(56)
    const cursor = first.versionsCursor
    expect(typeof cursor).toBe("number")
    const older = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, versionsCursor: String(cursor) },
    })
    const rest = older.versions as { version: number }[]
    expect(rest.some((version) => version.version === 2)).toBe(true)
    expect(rest.some((version) => version.version === 56)).toBe(false)
  })

  it("answers 404 for a missing matter and for a matter above clearance", async () => {
    const seeded = await seed()
    await expect(
      list({ token: seeded.partner.token, data: { firmId: seeded.firmId, matterId: uniq("missing") } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const restricted = uniq("matter")
    await adminDb().collection("matters").doc(restricted).set({
      firmId: seeded.firmId,
      title: "Restricted synthetic matter",
      classification: "privileged-restricted",
      status: "open",
    })
    const reader = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${restricted}_${reader.uid}`).set({
      firmId: seeded.firmId,
      matterId: restricted,
      userId: reader.uid,
      active: true,
    })
    await expect(
      list({ token: reader.token, data: { firmId: seeded.firmId, matterId: restricted } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      list({ token: reader.token, data: { firmId: seeded.firmId, matterId: uniq("absent") } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("returns 413 when an emulator inline version would not fit a Firestore document", async () => {
    const seeded = await seed()
    const previousKey = process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY
    const previousEmulator = process.env.FUNCTIONS_EMULATOR
    delete process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY
    process.env.FUNCTIONS_EMULATOR = "true"
    try {
      await expect(
        save({
          token: seeded.partner.token,
          data: {
            firmId: seeded.firmId,
            documentId: seeded.documentId,
            expectedVersion: 1,
            contentBase64: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(800 * 1024, 0x20)]).toString("base64"),
            mimeType: "application/octet-stream",
          },
        })
      ).rejects.toMatchObject({ status: 413, code: "payload_too_large" })
    } finally {
      if (previousKey === undefined) delete process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY
      else process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY = previousKey
      if (previousEmulator === undefined) delete process.env.FUNCTIONS_EMULATOR
      else process.env.FUNCTIONS_EMULATOR = previousEmulator
    }
  })

  it("refuses a retired document on list, view, save, share, label and revoke", async () => {
    const seeded = await seed()
    await adminDb().collection("documents").doc(seeded.documentId).update({ deleted: true })
    const listed = await list({ token: seeded.partner.token, data: { firmId: seeded.firmId, matterId: seeded.matterId } })
    expect(listed.items.some((item) => item.documentId === seeded.documentId)).toBe(false)
    const body = {
      firmId: seeded.firmId,
      documentId: seeded.documentId,
    }
    await expect(record({ token: seeded.partner.token, data: body })).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      save({
        token: seeded.partner.token,
        data: { ...body, expectedVersion: 1, contentBase64: Buffer.from("still here").toString("base64") },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      share({ token: seeded.partner.token, data: { ...body, granteeId: seeded.partner.uid } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      label({ token: seeded.partner.token, data: { ...body, labels: ["Exhibit"], title: "Gone", filename: "gone.pdf" } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      revoke({ token: seeded.partner.token, data: { ...body, granteeId: seeded.partner.uid } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("returns vault history only to a partner", async () => {
    const seeded = await seed()
    await record({ token: seeded.partner.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    const associate = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${associate.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: associate.uid,
      active: true,
    })
    const seen = await record({ token: associate.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    expect(seen.history).toEqual([])
    const again = await record({ token: seeded.partner.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    expect((again.history as unknown[]).length).toBeGreaterThan(0)
  })

  it("refuses a clerk revoking a partner grant", async () => {
    const seeded = await seed()
    const clerk = await mintIdToken({ firmId: seeded.firmId, role: "clerk", clearanceLevel: "internal" })
    const colleague = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    for (const uid of [clerk.uid, colleague.uid]) {
      await adminDb().collection("matter_members").doc(`${seeded.matterId}_${uid}`).set({
        firmId: seeded.firmId,
        matterId: seeded.matterId,
        userId: uid,
        active: true,
      })
    }
    await share({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
    })
    await expect(
      revoke({
        token: clerk.token,
        data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
      })
    ).rejects.toMatchObject({ status: 403, code: "role_not_permitted" })
  })

  it("lets a partner revoke a grant after the grantor's member row is deleted", async () => {
    const seeded = await seed()
    const remaining = await mintIdToken({ firmId: seeded.firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const colleague = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    for (const uid of [remaining.uid, colleague.uid]) {
      await adminDb().collection("matter_members").doc(`${seeded.matterId}_${uid}`).set({
        firmId: seeded.firmId,
        matterId: seeded.matterId,
        userId: uid,
        active: true,
      })
    }
    await share({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
    })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${seeded.partner.uid}`).delete()
    const revoked = await revoke({
      token: remaining.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: colleague.uid },
    })
    expect(revoked.revoked).toBe(true)
  })

  it("answers 404 when the matter is tombstoned", async () => {
    const seeded = await seed()
    await adminDb().collection("matter_tombstones").doc(seeded.matterId).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
    })
    await expect(
      list({ token: seeded.partner.token, data: { firmId: seeded.firmId, matterId: seeded.matterId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(
      record({ token: seeded.partner.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("does not return metadata to someone who is not a member of the matter", async () => {
    const seeded = await seed()
    await label({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        labels: ["Exhibit"],
        title: "Secret caption",
        filename: "secret.pdf",
      },
    })
    const bystander = await mintIdToken({ firmId: seeded.firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(
      record({ token: bystander.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("refuses a share to a member below the document clearance", async () => {
    const seeded = await seed()
    await adminDb().collection("documents").doc(seeded.documentId).update({ classification: "privileged" })
    const low = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${low.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: low.uid,
      active: true,
    })
    await expect(
      share({
        token: seeded.partner.token,
        data: { firmId: seeded.firmId, documentId: seeded.documentId, granteeId: low.uid },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("hides a title after the document label is raised", async () => {
    const seeded = await seed()
    await label({
      token: seeded.partner.token,
      data: {
        firmId: seeded.firmId,
        documentId: seeded.documentId,
        labels: ["Exhibit"],
        title: "Hidden title",
        filename: "hidden.pdf",
      },
    })
    await adminDb().collection("documents").doc(seeded.documentId).update({ classification: "privileged-restricted" })
    const low = await mintIdToken({ firmId: seeded.firmId, role: "associate", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${seeded.matterId}_${low.uid}`).set({
      firmId: seeded.firmId,
      matterId: seeded.matterId,
      userId: low.uid,
      active: true,
    })
    const listed = await list({ token: low.token, data: { firmId: seeded.firmId, matterId: seeded.matterId } })
    expect(JSON.stringify(listed)).not.toContain("Hidden title")
    await expect(
      record({ token: low.token, data: { firmId: seeded.firmId, documentId: seeded.documentId } })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const partnerView = await record({
      token: seeded.partner.token,
      data: { firmId: seeded.firmId, documentId: seeded.documentId },
    })
    expect(JSON.stringify(partnerView)).toContain("Hidden title")
  })

  it("rejects bytes whose type cannot be sniffed", async () => {
    const seeded = await seed()
    await expect(
      save({
        token: seeded.partner.token,
        data: {
          firmId: seeded.firmId,
          documentId: seeded.documentId,
          expectedVersion: 1,
          contentBase64: Buffer.from([0, 1, 2, 3, 4]).toString("base64"),
          mimeType: "application/pdf",
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" })
  })

  it("does not echo a missing document id as a found row", async () => {
    const seeded = await seed()
    try {
      await record({ token: seeded.partner.token, data: { firmId: seeded.firmId, documentId: uniq("missing") } })
      throw new Error("missing document was returned")
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect((err as ApiError).status).toBe(404)
      expect((err as ApiError).message).not.toContain(seeded.documentId)
    }
  })
})
