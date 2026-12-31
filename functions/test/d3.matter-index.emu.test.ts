import { randomUUID } from "node:crypto"
import { describe, expect, it } from "vitest"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { adminAuth, adminDb } from "../src/admin"
import { ocrTextId } from "../src/p1/ocrCall"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

function asCall<T>(run: (call: never) => Promise<T>) {
  return (input: { token: string; data: Record<string, unknown>; headers?: Record<string, string> }) =>
    run(input as never)
}

const build = asCall(viaApi<Record<string, unknown>>("buildMatterIndex"))
const refresh = asCall(viaApi<Record<string, unknown>>("refreshIndex"))
const exportIdx = asCall(viaApi<Record<string, unknown>>("exportIndex"))

const HASH = "ab".repeat(32)
const OCR_TEXT = "Synthetic plaint 2099 for Module 17."

describe.skipIf(!EMULATORS)("Module 17 matter index (emulator)", () => {
  async function seed(opts: { docClassification?: string; matterClassification?: string; draftClassification?: string } = {}) {
    const firmId = uniq("idx-firm")
    const matterId = uniq("idx-matter")
    const documentId = uniq("idx-doc")
    const draftId = uniq("idx-draft")
    const otherMatterId = uniq("idx-other")
    await adminDb().collection("firms").doc(firmId).set({ name: "Index firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic index matter",
      classification: opts.matterClassification ?? "internal",
      status: "open",
    })
    await adminDb().collection("matters").doc(otherMatterId).set({
      firmId,
      title: "Other matter",
      classification: "internal",
      status: "open",
    })
    for (const member of [partner, associate]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${member.uid}`).set({
        firmId,
        matterId,
        userId: member.uid,
        role: member === partner ? "partner" : "associate",
        active: true,
      })
    }
    const classification = opts.docClassification ?? "internal"
    await adminDb().collection("documents").doc(documentId).set({
      id: documentId,
      firmId,
      matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification,
      storagePath: `memory://${firmId}/${documentId}`,
      isImmutable: true,
      byteSize: OCR_TEXT.length,
      mimeType: "application/pdf",
      objectVersion: 1,
      uploadedBy: partner.uid,
      objectBytesStatus: "available",
    })
    await adminDb().collection("document_vault_meta").doc(documentId).set({
      firmId,
      matterId,
      classification,
      title: "Plaint scan",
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
        classification,
        contentHash: HASH,
        text: OCR_TEXT,
        truncated: false,
        provider: "local-ocr-stub",
        confidence: 1,
        lowConfidence: false,
        mimeType: "application/pdf",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const draftClassification = opts.draftClassification ?? "confidential"
    await adminDb().collection("drafts").doc(draftId).set({
      firmId,
      matterId,
      documentTypeId: "constitutional_petition_199",
      title: "Petition draft",
      classification: draftClassification,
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
        title: "Petition draft",
        body: "IN THE HIGH COURT. Synthetic petition body for pagination.",
        classification: draftClassification,
        bodySha256: "ef".repeat(32),
        kind: "create",
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
      })
    return { firmId, matterId, otherMatterId, documentId, draftId, partner, associate }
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

  it("lists candidates within clearance and omits a privileged document from an associate", async () => {
    const s = await seed({ docClassification: "privileged", matterClassification: "confidential", draftClassification: "confidential" })
    const partnerView = await build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(partnerView.stored).toBe(false)
    expect(partnerView.filed).toBe(false)
    expect(partnerView.transmitted).toBe(false)
    expect(partnerView.status).toBe("working")
    const partnerIds = (partnerView.candidates as Array<{ id: string }>).map((row) => row.id).sort()
    expect(partnerIds).toEqual([s.documentId, s.draftId].sort())
    const associateView = await build({ token: s.associate.token, data: { firmId: s.firmId, matterId: s.matterId } })
    const associateIds = (associateView.candidates as Array<{ id: string }>).map((row) => row.id)
    expect(associateIds).toEqual([s.draftId])
    expect(associateIds).not.toContain(s.documentId)
  })

  it("builds annexure ranges, marks estimates, and refuses an incomplete final label", async () => {
    const s = await seed()
    const working = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        oddAnnexureStart: true,
        items: [
          { kind: "document", id: s.documentId, pageCount: 1, confirmed: true },
          { kind: "draft", id: s.draftId },
        ],
      },
    })
    expect(working.status).toBe("working")
    expect(working.incomplete).toBe(true)
    expect(working.classification).toBe("confidential")
    const rows = working.rows as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      annexure: "Annexure A",
      id: s.documentId,
      startPage: 1,
      endPage: 1,
      confirmed: true,
      estimated: false,
      vaultHref: `/practice/matters/${s.matterId}/vault?documentId=${encodeURIComponent(s.documentId)}`,
    })
    expect(rows[1]).toMatchObject({
      annexure: "Annexure B",
      id: s.draftId,
      startPage: 3,
      blankBefore: 1,
      estimated: true,
      confirmed: false,
    })
    await expect(
      build({
        token: s.partner.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          asFinal: true,
          items: [
            { kind: "document", id: s.documentId, pageCount: 1, confirmed: true },
            { kind: "draft", id: s.draftId },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "index_not_final" })
  })

  it("labels a fully confirmed index final and refresh recomputes the same ranges", async () => {
    const s = await seed()
    const items = [
      { kind: "document", id: s.documentId, pageCount: 2, confirmed: true },
      { kind: "draft", id: s.draftId, pageCount: 1, confirmed: true },
    ]
    const built = await build({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, asFinal: true, items },
    })
    expect(built.status).toBe("final")
    expect(built.incomplete).toBe(false)
    expect((built.rows as Array<{ startPage: number; endPage: number }>).map((row) => [row.startPage, row.endPage])).toEqual([
      [1, 2],
      [3, 3],
    ])
    const again = await refresh({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, asFinal: true, items },
    })
    expect(again.status).toBe("final")
    expect(again.totalPages).toBe(3)
    expect(again.stored).toBe(false)
  })

  it("returns 404 for an above-clearance document, a cross-matter document, and a missing classification", async () => {
    const s = await seed({ docClassification: "privileged", matterClassification: "confidential" })
    await expect(
      build({
        token: s.associate.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })

    const otherDoc = uniq("idx-xdoc")
    await adminDb().collection("documents").doc(otherDoc).set({
      id: otherDoc,
      firmId: s.firmId,
      matterId: s.otherMatterId,
      contentHash: HASH,
      classification: "internal",
      mimeType: "application/pdf",
    })
    await adminDb().collection("matter_members").doc(`${s.otherMatterId}_${s.partner.uid}`).set({
      firmId: s.firmId,
      matterId: s.otherMatterId,
      userId: s.partner.uid,
      active: true,
    })
    await expect(
      build({
        token: s.partner.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "document", id: otherDoc, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })

    await adminDb().collection("documents").doc(s.documentId).update({ classification: FieldValue.delete() })
    await expect(
      build({
        token: s.partner.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("exports PDF and DOCX as download-only bytes and sets Cache-Control no-store", async () => {
    const s = await seed()
    const items = [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }]
    const pdf = await exportIdx({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, format: "pdf", items },
    })
    expect(pdf.filed).toBe(false)
    expect(pdf.transmitted).toBe(false)
    expect(pdf.mediaType).toBe("application/pdf")
    expect(pdf.filename).toBe(`matter-index-${s.matterId}-working.pdf`)
    expect(Buffer.from(String(pdf.bytesBase64), "base64").subarray(0, 5).toString("utf8")).toBe("%PDF-")
    const docx = await exportIdx({
      token: s.partner.token,
      data: { firmId: s.firmId, matterId: s.matterId, format: "docx", items },
    })
    expect(docx.mediaType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    expect(Buffer.from(String(docx.bytesBase64), "base64").subarray(0, 2).toString("utf8")).toBe("PK")

    const router = createRouter(ROUTES)
    const { res, out } = mockRes()
    const body = { matterId: s.matterId, items }
    await router(
      {
        method: "POST",
        path: "/api/d3/matter-index/buildMatterIndex",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${s.partner.token}`,
          "x-firm-id": s.firmId,
          "idempotency-key": randomUUID(),
          "x-forwarded-for": "198.51.100.17",
        },
        body,
        rawBody: Buffer.from(JSON.stringify(body)),
        ip: "127.0.0.1",
      } as never,
      res as never
    )
    expect(out.status).toBe(200)
    expect(String(out.headers["cache-control"] ?? out.headers["Cache-Control"]).toLowerCase()).toContain("no-store")
  })

  it("F09: rebuild replay after clearance drop or membership removal returns no index rows", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = {
        matterId: s.matterId,
        items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }],
      }
      await router(
        {
          method: "POST",
          path: "/api/d3/matter-index/buildMatterIndex",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.18",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post(s.partner.token)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Annexure A")
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await post(loweredToken)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("Annexure A")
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
    const revoked = await post(restoredToken)
    expect(revoked.status).toBe(404)
    expect((revoked.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(revoked.body)).not.toContain("Annexure A")
  })

  it("M03/M04: confirmed without a pageCount stays estimated and cannot be labelled final", async () => {
    const s = await seed()
    const built = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        items: [{ kind: "document", id: s.documentId, confirmed: true }],
      },
    })
    expect(built.status).toBe("working")
    expect(built.incomplete).toBe(true)
    const row = (built.rows as Array<Record<string, unknown>>)[0]
    expect(row?.confirmed).toBe(false)
    expect(row?.estimated).toBe(true)
    await expect(
      build({
        token: s.partner.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          asFinal: true,
          items: [{ kind: "document", id: s.documentId, confirmed: true }],
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "index_not_final" })
    const draftBuilt = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        items: [{ kind: "draft", id: s.draftId, confirmed: true }],
      },
    })
    const draftRow = (draftBuilt.rows as Array<Record<string, unknown>>)[0]
    expect(draftBuilt.incomplete).toBe(true)
    expect(draftRow?.confirmed).toBe(false)
    expect(draftRow?.estimated).toBe(true)
    await expect(
      build({
        token: s.partner.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          asFinal: true,
          items: [{ kind: "draft", id: s.draftId, confirmed: true }],
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "index_not_final" })
  })

  it("M05: intern is role_not_permitted", async () => {
    const s = await seed()
    const intern = await mintIdToken({ firmId: s.firmId, role: "intern", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${intern.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: intern.uid,
      role: "intern",
      active: true,
    })
    await expect(build({ token: intern.token, data: { firmId: s.firmId, matterId: s.matterId } })).rejects.toMatchObject({
      status: 403,
      code: "role_not_permitted",
    })
  })

  it("M07/M08/M09: draft cross-matter and clearance return 404 and stay out of the list", async () => {
    const s = await seed({ draftClassification: "privileged", matterClassification: "confidential" })
    await expect(
      build({
        token: s.associate.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "draft", id: s.draftId, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })

    const associateView = await build({ token: s.associate.token, data: { firmId: s.firmId, matterId: s.matterId } })
    const associateIds = (associateView.candidates as Array<{ id: string }>).map((row) => row.id)
    expect(associateIds).not.toContain(s.draftId)
    expect(JSON.stringify(associateView)).not.toContain("Petition draft")

    const otherDraft = uniq("idx-xdraft")
    await adminDb().collection("drafts").doc(otherDraft).set({
      firmId: s.firmId,
      matterId: s.otherMatterId,
      title: "Other matter draft",
      classification: "internal",
      currentVersion: 1,
      updatedAt: Timestamp.now(),
    })
    await adminDb()
      .collection("draft_versions")
      .doc(`${otherDraft}_1`)
      .set({
        firmId: s.firmId,
        matterId: s.otherMatterId,
        draftId: otherDraft,
        version: 1,
        title: "Other matter draft",
        body: "Cross-matter body.",
        classification: "internal",
      })
    await adminDb().collection("matter_members").doc(`${s.otherMatterId}_${s.partner.uid}`).set({
      firmId: s.firmId,
      matterId: s.otherMatterId,
      userId: s.partner.uid,
      active: true,
    })
    await expect(
      build({
        token: s.partner.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "draft", id: otherDraft, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("M11: a draft labelled internal whose current version is privileged is omitted from an associate list", async () => {
    const s = await seed({
      docClassification: "internal",
      matterClassification: "confidential",
      draftClassification: "internal",
    })
    await adminDb().collection("draft_versions").doc(`${s.draftId}_1`).update({
      classification: "privileged",
      title: "Privileged version title",
    })
    const associateView = await build({ token: s.associate.token, data: { firmId: s.firmId, matterId: s.matterId } })
    const associateIds = (associateView.candidates as Array<{ id: string; title?: string }>).map((row) => row.id)
    expect(associateIds).toEqual([s.documentId])
    expect(associateIds).not.toContain(s.draftId)
    expect(JSON.stringify(associateView.candidates)).not.toContain("Privileged version title")
    expect(JSON.stringify(associateView.candidates)).not.toContain("Petition draft")
    await expect(
      build({
        token: s.associate.token,
        data: { firmId: s.firmId, matterId: s.matterId, items: [{ kind: "draft", id: s.draftId, pageCount: 1, confirmed: true }] },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })

    const headerPriv = await seed({
      docClassification: "internal",
      matterClassification: "confidential",
      draftClassification: "privileged",
    })
    await adminDb().collection("draft_versions").doc(`${headerPriv.draftId}_1`).update({ classification: "internal" })
    const headerView = await build({ token: headerPriv.associate.token, data: { firmId: headerPriv.firmId, matterId: headerPriv.matterId } })
    const headerIds = (headerView.candidates as Array<{ id: string }>).map((row) => row.id)
    expect(headerIds).toEqual([headerPriv.documentId])
    expect(headerIds).not.toContain(headerPriv.draftId)
  })

  it("M13: index classification is the max of the matter and included items", async () => {
    const s = await seed({ matterClassification: "internal", docClassification: "internal", draftClassification: "confidential" })
    const built = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        items: [
          { kind: "document", id: s.documentId, pageCount: 1, confirmed: true },
          { kind: "draft", id: s.draftId, pageCount: 1, confirmed: true },
        ],
      },
    })
    expect(built.classification).toBe("confidential")
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, s.documentId, HASH))
      .update({ classification: "privileged" })
    const raised = await build({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }],
      },
    })
    expect(raised.classification).toBe("privileged")
    await expect(
      build({
        token: s.associate.token,
        data: {
          firmId: s.firmId,
          matterId: s.matterId,
          items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }],
        },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("M15: retired documents are omitted from the candidate list", async () => {
    const s = await seed()
    const retiredId = uniq("idx-retired")
    await adminDb().collection("documents").doc(retiredId).set({
      id: retiredId,
      firmId: s.firmId,
      matterId: s.matterId,
      contentHash: HASH,
      classification: "internal",
      mimeType: "application/pdf",
      deleted: true,
    })
    const view = await build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    const ids = (view.candidates as Array<{ id: string }>).map((row) => row.id)
    expect(ids).toContain(s.documentId)
    expect(ids).not.toContain(retiredId)
  })

  it("asFinal with empty items returns 400 and a final export keeps the unscoped filename", async () => {
    const s = await seed()
    await expect(
      build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, asFinal: true } })
    ).rejects.toMatchObject({ status: 400, code: "index_not_final" })
    await expect(
      build({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId, asFinal: true, items: [] } })
    ).rejects.toMatchObject({ status: 400, code: "index_not_final" })
    const finalPdf = await exportIdx({
      token: s.partner.token,
      data: {
        firmId: s.firmId,
        matterId: s.matterId,
        format: "pdf",
        asFinal: true,
        items: [{ kind: "document", id: s.documentId, pageCount: 1, confirmed: true }],
      },
    })
    expect(finalPdf.status).toBe("final")
    expect(finalPdf.filename).toBe(`matter-index-${s.matterId}.pdf`)
  })
})
