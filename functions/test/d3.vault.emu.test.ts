import { randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { newStore } from "@/platform/spine/store"
import { putImmutableDocumentObject, resetDocumentObjectStoreForTests } from "@/platform/documents/documentObjectStore"
import { adminDb } from "../src/admin"
import { ApiError, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const KEY = randomBytes(32).toString("hex")

describe.skipIf(!EMULATORS)("document vault viewer (emulator)", () => {
  const list = viaApi<{ items: { documentId: string }[] }>("listMatterDocuments")
  const record = viaApi<Record<string, unknown>>("getVaultRecord")
  const save = viaApi<{ version: number; versionId: string; contentHash: string }>("saveVersion")
  const share = viaApi<{ shared: boolean; granteeId: string }>("shareDocument")
  const label = viaApi<{ labels: string[] }>("setDocumentLabels")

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
    ).rejects.toMatchObject({ status: 403, code: "not_member" })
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
