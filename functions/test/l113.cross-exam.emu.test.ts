import { randomUUID } from "node:crypto"
import { describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { canonicalMatterMemberDocument } from "@/platform/d1/matterDocument"
import { adminAuth, adminDb } from "../src/admin"
import { ocrTextId } from "../src/p1/ocrCall"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi, ApiError } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

function asCall<T>(run: (call: never) => Promise<T>) {
  return (input: { token: string; data: Record<string, unknown>; headers?: Record<string, string> }) =>
    run(input as never)
}

const list = asCall(viaApi<Record<string, unknown>>("listCrossExamSources"))
const generate = asCall(viaApi<Record<string, unknown>>("generateCrossQuestions"))
const reorder = asCall(viaApi<Record<string, unknown>>("reorderCrossQuestions"))
const exportQ = asCall(viaApi<Record<string, unknown>>("exportCrossQuestions"))

const HASH = "ab".repeat(32)
const STMT = "I arrived on 12/01/2024 at 09:00 in Karachi. The sum was Rs 100,000."
const REC = "Attendance sheet: 11/01/2024 at 09:00 in Karachi. Receipt: Rs 250,000. The cheque of 12 January 2024 was presented."

describe.skipIf(!EMULATORS)("L11.3 cross-exam (emulator)", () => {
  async function seed(opts: { docClassification?: string; matterClassification?: string; recordText?: string } = {}) {
    const firmId = uniq("cx-firm")
    const matterId = uniq("cx-matter")
    const otherMatterId = uniq("cx-other")
    const statementId = uniq("cx-stmt")
    const recordId = uniq("cx-rec")
    await adminDb().collection("firms").doc(firmId).set({ name: "Cross firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic cross matter",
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
    const writeDoc = async (documentId: string, text: string, title: string) => {
      await adminDb().collection("documents").doc(documentId).set({
        id: documentId,
        firmId,
        matterId,
        contentHash: HASH,
        sourceChannel: "web",
        classification,
        storagePath: `memory://${firmId}/${documentId}`,
        isImmutable: true,
        byteSize: text.length,
        mimeType: "text/plain",
        objectVersion: 1,
        uploadedBy: partner.uid,
        objectBytesStatus: "available",
      })
      await adminDb().collection("document_vault_meta").doc(documentId).set({
        firmId,
        matterId,
        classification,
        title,
        filename: `${title}.txt`,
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
          text,
          truncated: false,
          provider: "local-ocr-stub",
          confidence: 1,
          lowConfidence: false,
          mimeType: "text/plain",
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        })
    }
    await writeDoc(statementId, STMT, "Witness statement")
    await writeDoc(recordId, opts.recordText ?? REC, "Record")
    return { firmId, matterId, otherMatterId, statementId, recordId, partner, associate }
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

  function payload(s: Awaited<ReturnType<typeof seed>>, extra: Record<string, unknown> = {}) {
    return {
      firmId: s.firmId,
      matterId: s.matterId,
      witnesses: [
        {
          name: "Synthetic opposing witness",
          statementIds: [{ kind: "document", id: s.statementId }],
          recordIds: [{ kind: "document", id: s.recordId }],
        },
      ],
      factsInIssue: ["12 January 2024"],
      ...extra,
    }
  }

  it("lists sources and generates closed questions quoting the record", async () => {
    const s = await seed()
    const listed = await list({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.stored).toBe(false)
    const ids = (listed.candidates as Array<{ id: string }>).map((row) => row.id)
    expect(ids).toEqual(expect.arrayContaining([s.statementId, s.recordId]))
    const built = await generate({ token: s.partner.token, data: payload(s) })
    expect(built.stored).toBe(false)
    expect(built.filed).toBe(false)
    expect(built.transmitted).toBe(false)
    expect(built.path).toBe("deterministic")
    const questions = built.questions as Array<Record<string, unknown>>
    expect(questions.length).toBeGreaterThan(0)
    expect(questions.some((q) => String(q.question).includes("100,000") && String(q.question).includes("250,000"))).toBe(true)
    expect(questions.every((q) => q.candidateForReview === true)).toBe(true)
    expect(questions.every((q) => q.openEnded === false)).toBe(true)
    expect(questions.every((q) => q.page === null)).toBe(true)
    expect(questions.some((q) => String(q.question).includes("12 January 2024"))).toBe(true)
    expect(JSON.stringify(built)).toContain("[REQUIRES VERIFICATION]")
  })

  it("returns 404 for a cross-matter document and for above-clearance sources", async () => {
    const s = await seed({ docClassification: "privileged", matterClassification: "confidential" })
    await expect(generate({ token: s.associate.token, data: payload(s) })).rejects.toMatchObject({ status: 404, code: "not_found" })
    const other = await seed()
    await expect(
      generate({
        token: s.partner.token,
        data: {
          ...payload(s),
          witnesses: [
            {
              name: "Synthetic opposing witness",
              statementIds: [{ kind: "document", id: other.statementId }],
              recordIds: [{ kind: "document", id: s.recordId }],
            },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("reports unread documents and still generates from readable sources", async () => {
    const s = await seed()
    await adminDb().collection("ocr_texts").doc(ocrTextId(s.firmId, s.recordId, HASH)).delete()
    const built = await generate({ token: s.partner.token, data: payload(s) })
    const unread = built.unread as Array<{ id: string; reason: string }>
    expect(unread.some((u) => u.id === s.recordId && u.reason === "unread")).toBe(true)
  })

  it("exports PDF bytes and sets Cache-Control no-store", async () => {
    const s = await seed()
    const exported = await exportQ({ token: s.partner.token, data: { ...payload(s), format: "pdf" } })
    expect(exported.stored).toBe(false)
    expect(exported.transmitted).toBe(false)
    expect(typeof exported.bytesBase64).toBe("string")
    expect(String(exported.filename)).toContain("cross-exam-")
    const router = createRouter(ROUTES)
    const { res, out } = mockRes()
    const body = { ...payload(s), format: "pdf" }
    delete (body as { firmId?: string }).firmId
    await router(
      {
        method: "POST",
        path: "/api/d7/cross-exam/exportCrossQuestions",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${s.partner.token}`,
          "x-firm-id": s.firmId,
          "idempotency-key": randomUUID(),
          "x-forwarded-for": "198.51.100.41",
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

  it("F09: rebuild replay after clearance drop or membership removal returns no questions", async () => {
    const s = await seed({ docClassification: "confidential", matterClassification: "confidential" })
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = {
        matterId: s.matterId,
        witnesses: [
          {
            name: "Synthetic opposing witness",
            statementIds: [{ kind: "document", id: s.statementId }],
            recordIds: [{ kind: "document", id: s.recordId }],
          },
        ],
        factsInIssue: ["12 January 2024"],
      }
      await router(
        {
          method: "POST",
          path: "/api/d7/cross-exam/generateCrossQuestions",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.42",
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
    expect(JSON.stringify(first.body)).toContain("12/01/2024")
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await post(loweredToken)
    expect(lowered.status).toBe(404)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(lowered.body)).not.toContain("12/01/2024")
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
    expect(JSON.stringify(revoked.body)).not.toContain("12/01/2024")
  })

  it("F09: replay after the live matter label is raised returns not_found and no questions", async () => {
    const s = await seed({ docClassification: "confidential", matterClassification: "confidential" })
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = {
        matterId: s.matterId,
        witnesses: [
          {
            name: "Synthetic opposing witness",
            statementIds: [{ kind: "document", id: s.statementId }],
            recordIds: [{ kind: "document", id: s.recordId }],
          },
        ],
        factsInIssue: ["12 January 2024"],
      }
      await router(
        {
          method: "POST",
          path: "/api/d7/cross-exam/generateCrossQuestions",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.43",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post(s.associate.token)
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("12/01/2024")
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    const upgraded = await post(s.associate.token)
    expect(upgraded.status).toBe(404)
    expect((upgraded.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(upgraded.body)).not.toContain("12/01/2024")
  })

  it("loads a draft as a record source and returns 404 for an unlabelled document", async () => {
    const s = await seed()
    const draftId = uniq("cx-draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        documentTypeId: "constitutional_petition_199",
        title: "Synthetic petition",
        classification: "internal",
        status: "draft",
        currentVersion: 1,
        currentBodySha256: "ef".repeat(32),
        locked: false,
        masterVersion: null,
        gateResult: null,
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
        title: "Synthetic petition",
        body: "Attendance sheet: 11/01/2024 at 09:00 in Karachi. Receipt: Rs 250,000.",
        classification: "internal",
        bodySha256: "ef".repeat(32),
        kind: "create",
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
      })
    const built = await generate({
      token: s.partner.token,
      data: {
        ...payload(s),
        witnesses: [
          {
            name: "Synthetic opposing witness",
            statementIds: [{ kind: "document", id: s.statementId }],
            recordIds: [{ kind: "draft", id: draftId }],
          },
        ],
      },
    })
    const questions = built.questions as Array<Record<string, unknown>>
    expect(questions.some((q) => String(q.sourceKind) === "draft" && String(q.sourceId) === draftId)).toBe(true)
    const blank = uniq("cx-blank")
    await adminDb().collection("documents").doc(blank).set({
      id: blank,
      firmId: s.firmId,
      matterId: s.matterId,
      contentHash: HASH,
      sourceChannel: "web",
      storagePath: `memory://${s.firmId}/${blank}`,
      isImmutable: true,
      byteSize: 4,
      mimeType: "text/plain",
      objectVersion: 1,
      uploadedBy: s.partner.uid,
      objectBytesStatus: "available",
    })
    await expect(
      generate({
        token: s.partner.token,
        data: {
          ...payload(s),
          witnesses: [
            {
              name: "Synthetic opposing witness",
              statementIds: [{ kind: "document", id: blank }],
              recordIds: [{ kind: "document", id: s.recordId }],
            },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("rejects intern role before any source load", async () => {
    const s = await seed()
    const intern = await mintIdToken({ firmId: s.firmId, role: "intern", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${intern.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: intern.uid,
      role: "intern",
      active: true,
    })
    await expect(generate({ token: intern.token, data: payload(s) })).rejects.toBeInstanceOf(ApiError)
    await expect(generate({ token: intern.token, data: payload(s) })).rejects.toMatchObject({ status: 403, code: "role_not_permitted" })
  })

  it("serves list, generate, reorder and export when the canonical membership row has no active field", async () => {
    const s = await seed()
    await adminDb()
      .collection("matter_members")
      .doc(`${s.matterId}_${s.partner.uid}`)
      .set({
        ...canonicalMatterMemberDocument({
          firmId: s.firmId,
          matterId: s.matterId,
          userId: s.partner.uid,
          addedBy: s.partner.uid,
          classification: "internal",
        }),
        role: "partner",
        createdAt: Timestamp.now(),
      })
    const listed = await list({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.matterId).toBe(s.matterId)
    const built = await generate({ token: s.partner.token, data: payload(s) })
    expect(built.stored).toBe(false)
    expect((built.questions as unknown[]).length).toBeGreaterThan(0)
    const reordered = await reorder({ token: s.partner.token, data: payload(s) })
    expect(reordered.matterId).toBe(s.matterId)
    const exported = await exportQ({ token: s.partner.token, data: { ...payload(s), format: "pdf" } })
    expect(exported.format).toBe("pdf")
  })

  it("returns 404 when membership active is false or a non-boolean value", async () => {
    const s = await seed()
    const memberRef = adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`)
    await memberRef.update({ active: false })
    await expect(list({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(generate({ token: s.partner.token, data: payload(s) })).rejects.toMatchObject({ status: 404, code: "not_found" })
    await memberRef.update({ active: "yes" })
    await expect(list({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(generate({ token: s.partner.token, data: payload(s) })).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("returns 400 when partyNames is present and invalid", async () => {
    const s = await seed()
    await expect(generate({ token: s.partner.token, data: { ...payload(s), partyNames: "Ali" } })).rejects.toMatchObject({
      status: 400,
      code: "invalid_body",
    })
    await expect(generate({ token: s.partner.token, data: { ...payload(s), partyNames: [""] } })).rejects.toMatchObject({
      status: 400,
      code: "invalid_body",
    })
    const built = await generate({ token: s.partner.token, data: { ...payload(s), partyNames: ["Synthetic party"] } })
    expect(built.stored).toBe(false)
  })

  it("generate makes no P1 call and writes none of ai_usage_logs, p1_decisions, or events", async () => {
    const s = await seed()
    const built = await generate({ token: s.partner.token, data: payload(s) })
    expect(built.path).toBe("deterministic")
    expect((built as { p1Used?: unknown }).p1Used).toBeUndefined()
    expect((await adminDb().collection("ai_usage_logs").where("firmId", "==", s.firmId).get()).size).toBe(0)
    expect((await adminDb().collection("p1_decisions").where("firmId", "==", s.firmId).get()).size).toBe(0)
    expect((await adminDb().collection("events").where("firmId", "==", s.firmId).get()).size).toBe(0)
  })

  it("returns 400 for an invalid witnessId instead of falling back to w1", async () => {
    const s = await seed()
    await expect(
      generate({
        token: s.partner.token,
        data: {
          ...payload(s),
          witnesses: [
            {
              witnessId: "bad/id",
              name: "Synthetic opposing witness",
              statementIds: [{ kind: "document", id: s.statementId }],
              recordIds: [{ kind: "document", id: s.recordId }],
            },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" })
  })

  it("mutant: OCR firm check — other-firm text at this firm's ocr path is unread", async () => {
    const s = await seed()
    const leak = "Rs 777,777 unique-other-firm-ocr-token"
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(s.firmId, s.recordId, HASH))
      .set({
        firmId: "other-firm",
        documentId: s.recordId,
        matterId: s.matterId,
        classification: "internal",
        contentHash: HASH,
        text: leak,
        truncated: false,
        provider: "local-ocr-stub",
        confidence: 1,
        lowConfidence: false,
        mimeType: "text/plain",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const built = await generate({ token: s.partner.token, data: payload(s) })
    const unread = built.unread as Array<{ id: string; reason: string }>
    expect(unread.some((u) => u.id === s.recordId && u.reason === "unread")).toBe(true)
    expect(JSON.stringify(built)).not.toContain("777,777")
    expect(JSON.stringify(built)).not.toContain("unique-other-firm-ocr-token")
  })

  it("mutant: unknown export format returns 400 and does not default to pdf", async () => {
    const s = await seed()
    await expect(exportQ({ token: s.partner.token, data: { ...payload(s), format: "rtf" } })).rejects.toMatchObject({
      status: 400,
      code: "invalid_body",
    })
  })

  it("mutant: unknown source kind is rejected with 400", async () => {
    const s = await seed()
    await expect(
      generate({
        token: s.partner.token,
        data: {
          ...payload(s),
          witnesses: [
            {
              name: "Synthetic opposing witness",
              statementIds: [{ kind: "note", id: s.statementId }],
              recordIds: [{ kind: "document", id: s.recordId }],
            },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" })
  })
})
