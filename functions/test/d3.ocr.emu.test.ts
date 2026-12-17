import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc as firestoreDoc, getDoc, updateDoc } from "firebase/firestore"
import { readFileSync } from "node:fs"
import path from "node:path"
import { adminApp, adminDb } from "../src/admin"
import { ocrTextId } from "../src/p1/ocrCall"
import { ROUTES, createRouter } from "../src/http/router"
import { ApiError, viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import { OCR_UNAVAILABLE_REVIEW } from "../src/d3/ocr/status"

function asCall<T>(run: (call: never) => Promise<T>) {
  return (input: { token: string; data: Record<string, unknown>; headers?: Record<string, string> }) =>
    run(input as never)
}

const getText = asCall(viaApi<Record<string, unknown>>("getOcrText"))
const getStatus = asCall(viaApi<Record<string, unknown>>("getOcrStatus"))
const listLow = asCall(viaApi<{ items: Record<string, unknown>[] }>("listLowConfidenceOcr"))
const reprocess = asCall(viaApi<Record<string, unknown>>("reprocessOcr"))
const review = asCall(viaApi<Record<string, unknown>>("reviewOcr"))

const TEXT = "Synthetic plaint 2099 for Module 8."
const HASH = "ab".repeat(32)

describe.skipIf(!EMULATORS)("Module 8 Auto-OCR lawyer routes (emulator)", () => {
  let rules: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    const projectId = adminApp().options.projectId ?? process.env.GCLOUD_PROJECT
    if (!projectId) throw new Error("no emulator project id")
    rules = await initializeTestEnvironment({
      projectId,
      firestore: { rules: readFileSync(path.resolve(__dirname, "../../firestore.rules"), "utf8"), host, port: Number(port) },
    })
  })

  afterAll(async () => {
    await rules?.cleanup()
  })

  async function seed(opts: {
    classification?: string
    matterClassification?: string
    mimeType?: string
    ocrText?: string
    lowConfidence?: boolean
    ocrClassification?: string
    ocrStatus?: string
    ocrFailureCode?: string | null
  } = {}) {
    const firmId = uniq("ocr-firm")
    const matterId = uniq("ocr-matter")
    const documentId = uniq("ocr-doc")
    await adminDb().collection("firms").doc(firmId).set({ name: "OCR firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic OCR matter",
      classification: opts.matterClassification ?? "internal",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({
      firmId,
      matterId,
      userId: partner.uid,
      role: "partner",
      active: true,
    })
    const classification = opts.classification ?? "internal"
    const contentHash = HASH
    await adminDb().collection("documents").doc(documentId).set({
      id: documentId,
      firmId,
      matterId,
      contentHash,
      sourceChannel: "web",
      classification,
      storagePath: `memory://${firmId}/${documentId}`,
      isImmutable: true,
      byteSize: TEXT.length,
      mimeType: opts.mimeType ?? "text/plain",
      objectVersion: 1,
      uploadedBy: partner.uid,
      objectBytesStatus: "available",
    })
    const resultId = ocrTextId(firmId, documentId, contentHash)
    const ocrClassification = opts.ocrClassification ?? classification
    await adminDb().collection("ocr_texts").doc(resultId).set({
      firmId,
      documentId,
      matterId,
      classification: ocrClassification,
      contentHash,
      text: opts.ocrText ?? TEXT,
      truncated: false,
      provider: "local-ocr-stub",
      confidence: opts.lowConfidence === true ? 0.4 : 1,
      lowConfidence: opts.lowConfidence === true,
      mimeType: opts.mimeType ?? "text/plain",
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const jobId = uniq("ocr-job")
    await adminDb().collection("jobs").doc(jobId).set({
      jobType: "ocr",
      firmId,
      documentId,
      matterId,
      classification,
      idempotencyKey: `idem-${jobId}`,
      ocrStatus: opts.ocrStatus ?? "done",
      ocrFailureCode: opts.ocrFailureCode ?? null,
      ocrResultId: resultId,
    })
    return { firmId, matterId, documentId, contentHash, partner, resultId, jobId }
  }

  it("getOcrText returns the stored row for a cleared member", async () => {
    const s = await seed()
    const body = await getText({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(body.documentId).toBe(s.documentId)
    expect(body.text).toBe(TEXT)
    expect(body.classification).toBe("internal")
    expect(body.lowConfidence).toBe(false)
    expect(body.truncated).toBe(false)
    expect(body.ocrStatus).toBe("done")
    expect(body.ocrTextId).toBe(s.resultId)
    expect(body.unavailableReason).toBe(null)
  })

  it("getOcrText answers 404 for another firm, a non-member, and a caller below the stored or document label", async () => {
    const s = await seed({ classification: "confidential", ocrClassification: "confidential", matterClassification: "confidential" })
    const otherFirm = uniq("ocr-other")
    await adminDb().collection("firms").doc(otherFirm).set({ name: "Other", plan: "internal", dataResidency: "PK" })
    const outsider = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(getText({ token: outsider.token, data: { firmId: otherFirm, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const stranger = await mintIdToken({ firmId: s.firmId, role: "clerk", clearanceLevel: "privileged-restricted" })
    await expect(getText({ token: stranger.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const low = await mintIdToken({ firmId: s.firmId, role: "clerk", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${low.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: low.uid,
      role: "clerk",
      active: true,
    })
    await expect(getText({ token: low.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("getOcrText answers 404 when the document label rises above the caller after OCR publish", async () => {
    const s = await seed({ classification: "internal", ocrClassification: "internal", matterClassification: "internal" })
    const clerk = await mintIdToken({ firmId: s.firmId, role: "clerk", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${clerk.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: clerk.uid,
      role: "clerk",
      active: true,
    })
    const first = await getText({ token: clerk.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(first.text).toBe(TEXT)
    await adminDb().collection("documents").doc(s.documentId).update({ classification: "privileged" })
    await expect(getText({ token: clerk.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("intern is role_not_permitted, not a 404 leak", async () => {
    const s = await seed()
    const intern = await mintIdToken({ firmId: s.firmId, role: "intern", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${intern.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: intern.uid,
      role: "intern",
      active: true,
    })
    await expect(getText({ token: intern.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 403,
      code: "role_not_permitted",
    })
  })

  it("getOcrText answers 404 when the stored OCR label is above the caller even if the document is readable", async () => {
    const s = await seed({ classification: "internal", ocrClassification: "privileged", matterClassification: "internal" })
    const clerk = await mintIdToken({ firmId: s.firmId, role: "clerk", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${clerk.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: clerk.uid,
      role: "clerk",
      active: true,
    })
    await expect(getText({ token: clerk.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("getOcrStatus surfaces blocked provider_unsupported for the lawyer", async () => {
    const s = await seed({ ocrStatus: "failed", ocrFailureCode: "provider_unsupported", lowConfidence: true, mimeType: "image/png", ocrText: "" })
    const body = await getStatus({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(body.ocrStatus).toBe("blocked")
    expect(body.reason).toBe("provider_unsupported")
    expect(body.unavailableReason).toBe(OCR_UNAVAILABLE_REVIEW)
    expect(JSON.stringify(body)).not.toContain(TEXT)
  })

  it("listLowConfidenceOcr lists only unreviewed low-confidence rows the caller can read", async () => {
    const s = await seed({ lowConfidence: true, mimeType: "image/png", ocrText: "" })
    const listed = await listLow({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.items).toEqual([
      expect.objectContaining({
        documentId: s.documentId,
        lowConfidence: true,
        unavailableReason: OCR_UNAVAILABLE_REVIEW,
        reviewed: false,
      }),
    ])
    const otherMatter = uniq("ocr-other-m")
    await adminDb().collection("matters").doc(otherMatter).set({
      firmId: s.firmId,
      title: "Other",
      classification: "internal",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${otherMatter}_${s.partner.uid}`).set({
      firmId: s.firmId,
      matterId: otherMatter,
      userId: s.partner.uid,
      role: "partner",
      active: true,
    })
    const empty = await listLow({ token: s.partner.token, data: { firmId: s.firmId, matterId: otherMatter } })
    expect(empty.items).toEqual([])
  })

  it("listLowConfidenceOcr omits blocked scans and reviewOcr still marks a listed item", async () => {
    const listedSeed = await seed({ lowConfidence: true, mimeType: "image/png", ocrText: "IHDR\nIDAT" })
    const blockedId = uniq("ocr-doc-blocked")
    await adminDb().collection("documents").doc(blockedId).set({
      id: blockedId,
      firmId: listedSeed.firmId,
      matterId: listedSeed.matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `memory://${listedSeed.firmId}/${blockedId}`,
      isImmutable: true,
      byteSize: 1,
      mimeType: "image/png",
      objectVersion: 1,
      uploadedBy: listedSeed.partner.uid,
      objectBytesStatus: "available",
    })
    const blockedOcr = ocrTextId(listedSeed.firmId, blockedId, HASH)
    await adminDb().collection("ocr_texts").doc(blockedOcr).set({
      firmId: listedSeed.firmId,
      documentId: blockedId,
      matterId: listedSeed.matterId,
      classification: "internal",
      contentHash: HASH,
      text: "",
      truncated: false,
      provider: "local-ocr-stub",
      confidence: 0.2,
      lowConfidence: true,
      mimeType: "image/png",
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    await adminDb().collection("jobs").doc(uniq("ocr-job-blocked")).set({
      jobType: "ocr",
      firmId: listedSeed.firmId,
      documentId: blockedId,
      matterId: listedSeed.matterId,
      classification: "internal",
      idempotencyKey: `idem-${blockedId}`,
      ocrStatus: "failed",
      ocrFailureCode: "provider_unsupported",
      ocrResultId: blockedOcr,
    })
    const noRowId = uniq("ocr-doc-blocked-norow")
    await adminDb().collection("documents").doc(noRowId).set({
      id: noRowId,
      firmId: listedSeed.firmId,
      matterId: listedSeed.matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `memory://${listedSeed.firmId}/${noRowId}`,
      isImmutable: true,
      byteSize: 1,
      mimeType: "image/png",
      objectVersion: 1,
      uploadedBy: listedSeed.partner.uid,
      objectBytesStatus: "available",
    })
    await adminDb().collection("jobs").doc(uniq("ocr-job-norow")).set({
      jobType: "ocr",
      firmId: listedSeed.firmId,
      documentId: noRowId,
      matterId: listedSeed.matterId,
      classification: "internal",
      idempotencyKey: `idem-${noRowId}`,
      ocrStatus: "failed",
      ocrFailureCode: "provider_unsupported",
      ocrResultId: null,
    })
    const listed = await listLow({
      token: listedSeed.partner.token,
      data: { firmId: listedSeed.firmId, matterId: listedSeed.matterId },
    })
    expect(listed.items.map((item) => item.documentId)).toEqual([listedSeed.documentId])
    expect(listed.items.some((item) => item.documentId === blockedId || item.documentId === noRowId)).toBe(false)
    const marked = await review({
      token: listedSeed.partner.token,
      data: { firmId: listedSeed.firmId, documentId: listed.items[0]!.documentId },
    })
    expect(marked.reviewed).toBe(true)
    expect(marked.documentId).toBe(listedSeed.documentId)
  })

  it("getOcrText returns null text for image-only scans that need review, not stub fragments", async () => {
    const s = await seed({ lowConfidence: true, mimeType: "image/png", ocrText: "IHDR\nIDAT" })
    const body = await getText({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(body.unavailableReason).toBe(OCR_UNAVAILABLE_REVIEW)
    expect(body.text).toBe(null)
    expect(JSON.stringify(body)).not.toContain("IHDR")
    expect(JSON.stringify(body)).not.toContain("IDAT")
  })

  it("listLowConfidenceOcr skips an above-clearance OCR row and still returns the rest", async () => {
    const s = await seed({
      classification: "internal",
      ocrClassification: "internal",
      matterClassification: "internal",
      lowConfidence: true,
      mimeType: "image/png",
      ocrText: "",
    })
    const sealedId = uniq("ocr-doc-sealed")
    await adminDb().collection("documents").doc(sealedId).set({
      id: sealedId,
      firmId: s.firmId,
      matterId: s.matterId,
      contentHash: HASH,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `memory://${s.firmId}/${sealedId}`,
      isImmutable: true,
      byteSize: 1,
      mimeType: "image/png",
      objectVersion: 1,
      uploadedBy: s.partner.uid,
      objectBytesStatus: "available",
    })
    const sealedOcr = ocrTextId(s.firmId, sealedId, HASH)
    await adminDb().collection("ocr_texts").doc(sealedOcr).set({
      firmId: s.firmId,
      documentId: sealedId,
      matterId: s.matterId,
      classification: "privileged",
      contentHash: HASH,
      text: "",
      truncated: false,
      provider: "local-ocr-stub",
      confidence: 0.2,
      lowConfidence: true,
      mimeType: "image/png",
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const clerk = await mintIdToken({ firmId: s.firmId, role: "clerk", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${clerk.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: clerk.uid,
      role: "clerk",
      active: true,
    })
    const listed = await listLow({ token: clerk.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.items.map((item) => item.documentId).sort()).toEqual([s.documentId])
    expect(listed.items.some((item) => item.documentId === sealedId)).toBe(false)
  })

  it("reviewOcr marks reviewed and never lowers classification", async () => {
    const s = await seed({
      classification: "privileged",
      ocrClassification: "privileged",
      matterClassification: "privileged",
      lowConfidence: true,
      mimeType: "image/png",
      ocrText: "",
    })
    const body = await review({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(body.reviewed).toBe(true)
    expect(body.classification).toBe("privileged")
    const stored = await adminDb().collection("ocr_texts").doc(s.resultId).get()
    expect(stored.get("reviewed")).toBe(true)
    expect(stored.get("classification")).toBe("privileged")
    expect(stored.get("reviewedBy")).toBe(s.partner.uid)
    await adminDb().collection("documents").doc(s.documentId).update({ classification: "internal" })
    const again = await review({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })
    expect(again.classification).toBe("privileged")
    expect((await adminDb().collection("ocr_texts").doc(s.resultId).get()).get("classification")).toBe("privileged")
    const listed = await listLow({ token: s.partner.token, data: { firmId: s.firmId, matterId: s.matterId } })
    expect(listed.items).toEqual([])
  })

  it("reprocessOcr queues a new legacy d3.ocr job, audits, and leaves the original document unchanged", async () => {
    const s = await seed()
    const before = (await adminDb().collection("documents").doc(s.documentId).get()).data()
    const key = randomUUID()
    const body = await reprocess({
      token: s.partner.token,
      data: { firmId: s.firmId, documentId: s.documentId },
      headers: { "idempotency-key": key },
    })
    expect(body.ocrStatus).toBe("queued")
    expect(body.fidelity).toBe("high")
    expect(body.documentId).toBe(s.documentId)
    expect(typeof body.jobId).toBe("string")
    const after = (await adminDb().collection("documents").doc(s.documentId).get()).data()
    expect(after).toEqual(before)
    const job = (await adminDb().collection("jobs").doc(String(body.jobId)).get()).data()
    expect(job?.jobType).toBe("ocr")
    expect(job?.ocrFidelity).toBe("high")
    expect(job?.engine).toBeUndefined()
    const audits = await adminDb().collection("audit_log").where("target", "==", `documents/${s.documentId}`).get()
    expect(audits.docs.some((row) => row.data().action === "ocr.reprocess" && row.data().decision === "allow")).toBe(true)
  })

  it("F09: reprocessOcr same-key replay is redacted and returns no OCR text after clearance drop or membership removal", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      await router(
        {
          method: "POST",
          path: "/api/d3/ocr/reprocessOcr",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.21",
          },
          body: { documentId: s.documentId },
          rawBody: Buffer.from(JSON.stringify({ documentId: s.documentId })),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post(s.partner.token)
    expect(first.status).toBe(200)
    expect((first.body as { jobId: string }).jobId).toMatch(/^ocrR/)
    expect(JSON.stringify(first.body)).not.toContain(TEXT)
    const replay = await post(s.partner.token)
    expect(replay.status).toBe(200)
    expect(replay.body).toEqual({ redacted: true, reused: true })
    expect(JSON.stringify(replay.body)).not.toContain(TEXT)
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "internal" })
    const lowered = await post(s.partner.token)
    expect(lowered.status).toBe(200)
    expect(JSON.stringify(lowered.body)).not.toContain(TEXT)
    expect((lowered.body as { text?: unknown }).text).toBeUndefined()
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const removed = await post(s.partner.token)
    expect(removed.status).toBe(200)
    expect(JSON.stringify(removed.body)).not.toContain(TEXT)
    await expect(getText({ token: s.partner.token, data: { firmId: s.firmId, documentId: s.documentId } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("every OCR route sends Cache-Control no-store", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const routes = ROUTES.filter((route) => route.path.startsWith("/api/d3/ocr"))
    expect(routes).toHaveLength(5)
    for (const route of routes) {
      const isGet = route.method === "GET"
      const { res, out } = mockRes()
      const body = route.path.includes("listLowConfidenceOcr") ? { matterId: s.matterId } : { documentId: s.documentId }
      const query = Object.fromEntries(Object.entries(body).map(([name, value]) => [name, String(value)]))
      await router(
        {
          method: route.method,
          path: route.path,
          headers: {
            authorization: `Bearer ${s.partner.token}`,
            "x-firm-id": s.firmId,
            "x-forwarded-for": "203.0.113.50",
            ...(isGet ? {} : { "content-type": "application/json", "idempotency-key": randomUUID() }),
          },
          body: isGet ? {} : body,
          rawBody: Buffer.from(JSON.stringify(body)),
          query: isGet ? query : undefined,
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      expect([route.path, out.headers["cache-control"]]).toEqual([route.path, "no-store"])
    }
  })

  it("client SDK cannot write review fields on ocr_texts", async () => {
    const s = await seed({ lowConfidence: true })
    const db = rules.authenticatedContext(s.partner.uid, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    }).firestore()
    await assertFails(updateDoc(firestoreDoc(db, "ocr_texts", s.resultId), { reviewed: true, classification: "public" }))
    await assertFails(updateDoc(firestoreDoc(db, "ocr_texts", s.resultId), { classification: "public" }))
    const seen = await getDoc(firestoreDoc(db, "ocr_texts", s.resultId))
    expect(seen.get("classification")).toBe("internal")
    expect(seen.get("reviewed")).toBeUndefined()
  })
})

describe.skipIf(!EMULATORS)("Module 8 missing document", () => {
  it("unknown documentId is 404 not_found, never 400", async () => {
    const firmId = uniq("ocr-miss")
    await adminDb().collection("firms").doc(firmId).set({ name: "Miss", plan: "internal" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(getText({ token: partner.token, data: { firmId, documentId: "missing-doc-id-xx" } })).rejects.toBeInstanceOf(ApiError)
    await expect(getText({ token: partner.token, data: { firmId, documentId: "missing-doc-id-xx" } })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })
})
