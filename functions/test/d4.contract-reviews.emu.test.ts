import { randomUUID } from "node:crypto"
import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { adminDb } from "../src/admin"
import { encodeCursor } from "../src/d1/pagination"
import { ocrTextId } from "../src/p1/ocrCall"
import { buildDocx, exportBytes } from "../src/d4/contractMaker/exportBinary"
import { REVIEW_VERIFICATION_LABEL } from "../src/d4/contractReview/types"
import { ROUTES, createRouter } from "../src/http/router"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

type ReviewRead = {
  reviewId: string
  matterId: string
  title: string
  classification: string
  currentVersion: number
  analysisSource: string
  sourceText: string
  memorandumBody: string
  flags: Array<{ kind: string; severity: string; excerpt: string; rationale: string; lawPoint: { requiresVerification: boolean; citation: unknown; text: string } }>
  redlines: Array<{ available: boolean; reason: string; clauseTypeId: string; suggestedBody: string | null; diff: unknown[] }>
  clauses: Array<{ heading: string; clauseTypeId: string | null }>
}

type ReviewView = { reviewId: string; title: string }
type TemplateView = { templateId: string }

const reviewApi = viaApi<ReviewRead>("reviewContract")
const getApi = viaApi<ReviewRead>("getContractReview")
const listApi = viaApi<{ items: ReviewView[]; nextCursor: string | null }>("listContractReviews")
const compareApi = viaApi<{
  sourceDiff: unknown[]
  flagChanges: Array<{ kind: string; change: string; excerpt: string }>
  clauseMapChanges: Array<{ clauseTypeId: string | null; change: string }>
}>("compareVersions")
const exportApi = viaApi<{ filename: string; mediaType: string; bytesBase64: string; format: string }>("exportRiskReport")
const createTemplateApi = viaApi<TemplateView>("createTemplate")
const approveTemplateApi = viaApi<{ saved: boolean }>("approveTemplate")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })

type Member = { uid: string; token: string }
type Firm = { firmId: string; matterId: string; P: Member; intern: Member; outsider: Member }

async function addMember(firmId: string, matterId: string, uid: string): Promise<void> {
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, classification: "internal" })
}

async function newFirm(): Promise<Firm> {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", rateLimits: { general: 1000 } })
  const matterId = uniq("matter")
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, classification: "internal", title: "Corporate matter", stage: "pre_filing", status: "open", createdAt: Timestamp.now() })
  const mint = async (role: string, member = true): Promise<Member> => {
    const m = await mintIdToken(claims(firmId, role))
    if (member) await addMember(firmId, matterId, m.uid)
    return m
  }
  const [P, intern, outsider] = [await mint("partner"), await mint("intern"), await mint("partner", false)]
  return { firmId, matterId, P, intern, outsider }
}

const send = <T>(api: (c: never) => Promise<T>, f: Firm, m: Member, data: Record<string, unknown>): Promise<T> =>
  api({ token: m.token, data: { firmId: f.firmId, ...data } } as never)

function expectErr(err: ApiError, status: number, code: string): void {
  expect({ status: err.status, code: err.code }).toEqual({ status, code })
}

const byFirm = async (collection: string, firmId: string): Promise<Array<{ id: string; data: DocumentData }>> =>
  (await adminDb().collection(collection).where("firmId", "==", firmId).get()).docs.map((d) => ({ id: d.id, data: d.data() }))

const RISKY = `THIS AGREEMENT is made BETWEEN Alpha (Pvt) Ltd AND Beta Traders.

1. Indemnity
The Consultant shall indemnify the Company against all losses without limit.

2. Term
This Agreement continues until terminated and shall automatically renew for successive one-year terms.

3. Non-compete
The Consultant shall not compete with the Company worldwide in perpetuity in any business.

4. Governing law
This Agreement is governed by the laws of England and Wales. The courts of Karachi shall have exclusive jurisdiction.

5. Termination
The Company may terminate this Agreement immediately without cause and without notice.
`

function clearKeys(): void {
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

describe.skipIf(!EMULATORS)("Module 26 contract review", () => {
  it("reviews pasted text, flags risk, exports a memorandum, and stays on the rule path when keys are cleared", async () => {
    clearKeys()
    const f = await newFirm()
    const created = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Other side services agreement",
      contractTypeId: "services_agreement",
      text: RISKY,
    })
    expect(created.reviewId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(created.currentVersion).toBe(1)
    expect(created.analysisSource).toBe("rule_fallback")
    expect(created.memorandumBody).toContain("CONTRACT REVIEW MEMORANDUM")
    expect(created.memorandumBody).toContain("contract_review_memo")
    expect(created.memorandumBody).toContain(REVIEW_VERIFICATION_LABEL)
    const kinds = new Set(created.flags.map((flag) => flag.kind))
    expect(kinds.has("one_sided_indemnity")).toBe(true)
    expect(kinds.has("uncapped_liability")).toBe(true)
    expect(kinds.has("auto_renewal")).toBe(true)
    expect(kinds.has("non_compete_scope")).toBe(true)
    expect(kinds.has("governing_law_forum_mismatch")).toBe(true)
    expect(kinds.has("unusual_termination")).toBe(true)
    expect(kinds.has("missing_stamp_duty_or_execution")).toBe(true)
    for (const flag of created.flags) {
      expect(flag.lawPoint.requiresVerification).toBe(true)
      expect(flag.lawPoint.citation).toBeNull()
      expect(flag.lawPoint.text).toContain(REVIEW_VERIFICATION_LABEL)
      expect(flag.excerpt.length).toBeGreaterThan(0)
      expect(flag.rationale.length).toBeGreaterThan(0)
    }
    expect(created.redlines.every((row) => row.reason === "no_firm_template" && row.suggestedBody === null)).toBe(true)
    const stored = (await adminDb().collection("contract_reviews").doc(created.reviewId).get()).data()
    expect(stored).toMatchObject({ firmId: f.firmId, matterId: f.matterId, title: "Other side services agreement", currentVersion: 1 })
    const v1 = (await adminDb().collection("contract_review_versions").doc(`${created.reviewId}_1`).get()).data()
    expect(v1).toMatchObject({ firmId: f.firmId, reviewId: created.reviewId, version: 1 })

    const listed = await send(listApi, f, f.P, { matterId: f.matterId })
    expect(listed.items.map((item) => item.reviewId)).toContain(created.reviewId)
    const got = await send(getApi, f, f.P, { reviewId: created.reviewId })
    expect(got.memorandumBody).toBe(created.memorandumBody)

    const compared = await send(compareApi, f, f.P, { leftReviewId: created.reviewId, rightReviewId: created.reviewId })
    expect(compared.flagChanges).toEqual([])

    const docx = await send(exportApi, f, f.P, { reviewId: created.reviewId, format: "docx" })
    expect(docx.filename).toBe(`${created.reviewId}.docx`)
    expect(Buffer.from(docx.bytesBase64, "base64").subarray(0, 2).toString()).toBe("PK")
    const pdf = await send(exportApi, f, f.P, { reviewId: created.reviewId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8").startsWith("%PDF-1.4")).toBe(true)
  })

  it("offers a redline only from a partner-approved firm template", async () => {
    clearKeys()
    const f = await newFirm()
    const tmpl = await send(createTemplateApi, f, f.P, {
      name: "House indemnity",
      clauseTypeId: "indemnity",
      body: "Each Party shall indemnify the other against third-party claims arising from its own breach. [REQUIRES VERIFICATION]",
      variables: [],
    })
    await send(approveTemplateApi, f, f.P, { templateId: tmpl.templateId })
    const created = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Indemnity review",
      contractTypeId: "services_agreement",
      text: RISKY,
    })
    const offered = created.redlines.filter((row) => row.available)
    expect(offered.some((row) => row.clauseTypeId === "indemnity" && row.suggestedBody?.includes("Each Party shall indemnify"))).toBe(true)
    expect(offered.every((row) => Array.isArray(row.diff) && row.diff.length > 0)).toBe(true)
  })

  it("refuses an intern and a non-member; stores nothing for them", async () => {
    clearKeys()
    const f = await newFirm()
    expectErr(
      await apiErrorOf(send(reviewApi, f, f.intern, { matterId: f.matterId, title: "X", text: RISKY })),
      403,
      "intern_channel_denied"
    )
    expectErr(
      await apiErrorOf(send(reviewApi, f, f.outsider, { matterId: f.matterId, title: "X", text: RISKY })),
      403,
      "not_member"
    )
    expect(await byFirm("contract_reviews", f.firmId)).toHaveLength(0)
  })

  it("does not leak another firm's review id", async () => {
    clearKeys()
    const a = await newFirm()
    const b = await newFirm()
    const created = await send(reviewApi, a, a.P, { matterId: a.matterId, title: "A review", text: RISKY })
    expectErr(await apiErrorOf(send(getApi, b, b.P, { reviewId: created.reviewId })), 404, "not_found")
    expectErr(await apiErrorOf(send(reviewApi, a, a.P, { matterId: b.matterId, title: "Cross", text: RISKY })), 404, "not_found")
  })

  it("stores a vault-sourced review at the source label, not the matter floor", async () => {
    clearKeys()
    const f = await newFirm()
    const documentId = uniq("doc")
    const contentHash = "hash-restricted-review-source"
    await adminDb()
      .collection("documents")
      .doc(documentId)
      .set({
        id: documentId,
        firmId: f.firmId,
        matterId: f.matterId,
        contentHash,
        sourceChannel: "web",
        classification: "confidential",
        storagePath: `memory://${f.firmId}/${documentId}`,
        isImmutable: true,
        byteSize: 32,
        mimeType: "text/plain",
        objectVersion: 1,
        uploadedBy: "system",
        objectBytesStatus: "available",
      })
    await adminDb()
      .collection("ocr_texts")
      .doc(ocrTextId(f.firmId, documentId, contentHash))
      .set({ firmId: f.firmId, documentId, classification: "confidential", text: RISKY })
    const created = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Vault review",
      sourceKind: "vault",
      documentId,
    })
    expect(created.classification).toBe("confidential")
    const stored = (await adminDb().collection("contract_reviews").doc(created.reviewId).get()).data()
    expect(stored?.classification).toBe("confidential")
    const low = await mintIdToken(claims(f.firmId, "partner", "internal"))
    await addMember(f.firmId, f.matterId, low.uid)
    expectErr(await apiErrorOf(send(getApi, f, { uid: low.uid, token: low.token }, { reviewId: created.reviewId })), 404, "not_found")
    const listed = await send(listApi, f, { uid: low.uid, token: low.token }, { matterId: f.matterId })
    expect(listed.items.map((item) => item.reviewId)).not.toContain(created.reviewId)
  })

  it("reviews an uploaded DOCX and PDF through the existing upload path", async () => {
    clearKeys()
    const f = await newFirm()
    const docx = buildDocx("Instrument", RISKY)
    const fromDocx = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Uploaded DOCX",
      contractTypeId: "services_agreement",
      sourceKind: "upload",
      filename: "other-side.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytesBase64: docx.toString("base64"),
    })
    expect(fromDocx.reviewId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(fromDocx.flags.some((flag) => flag.kind === "one_sided_indemnity")).toBe(true)
    expect(fromDocx.memorandumBody).toContain(REVIEW_VERIFICATION_LABEL)
    const pdf = exportBytes("pdf", "Instrument", RISKY)
    const fromPdf = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Uploaded PDF",
      contractTypeId: "services_agreement",
      sourceKind: "upload",
      filename: "other-side.pdf",
      mimeType: "application/pdf",
      bytesBase64: pdf.bytes.toString("base64"),
    })
    expect(fromPdf.reviewId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(fromPdf.memorandumBody).toContain("CONTRACT REVIEW MEMORANDUM")
    expect(fromPdf.flags.length).toBeGreaterThan(0)
  })

  it("diffs two reviews and reports flag and source changes", async () => {
    clearKeys()
    const f = await newFirm()
    const left = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Left instrument",
      contractTypeId: "services_agreement",
      text: RISKY,
    })
    const right = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Right instrument",
      contractTypeId: "services_agreement",
      text: `THIS AGREEMENT is made BETWEEN Alpha (Pvt) Ltd AND Beta Traders.

1. Indemnity
Each Party shall indemnify the other against third-party claims arising from its own breach.

2. Term
This Agreement continues until 31 December 2027.

3. Governing law
This Agreement is governed by the laws of Pakistan. The courts of Karachi shall have exclusive jurisdiction.
`,
    })
    const compared = await send(compareApi, f, f.P, { leftReviewId: left.reviewId, rightReviewId: right.reviewId })
    expect(compared.sourceDiff.length).toBeGreaterThan(0)
    expect(compared.flagChanges.some((row) => row.kind === "auto_renewal" && row.change === "removed")).toBe(true)
    expect(compared.flagChanges.some((row) => row.kind === "one_sided_indemnity" && row.change === "removed")).toBe(true)
    expect(compared.clauseMapChanges.length).toBeGreaterThan(0)
  })

  it("M19: a vault document of another matter is 404, not 400 matter_mismatch", async () => {
    clearKeys()
    const f = await newFirm()
    const otherMatter = uniq("other-matter")
    await adminDb()
      .collection("matters")
      .doc(otherMatter)
      .set({ firmId: f.firmId, classification: "internal", title: "Other", stage: "pre_filing", status: "open", createdAt: Timestamp.now() })
    await addMember(f.firmId, otherMatter, f.P.uid)
    const documentId = uniq("doc")
    await adminDb()
      .collection("documents")
      .doc(documentId)
      .set({
        id: documentId,
        firmId: f.firmId,
        matterId: otherMatter,
        contentHash: "hash-other-matter",
        sourceChannel: "web",
        classification: "internal",
        storagePath: `memory://${f.firmId}/${documentId}`,
        isImmutable: true,
        byteSize: 32,
        mimeType: "text/plain",
        objectVersion: 1,
        uploadedBy: "system",
        objectBytesStatus: "available",
      })
    expectErr(
      await apiErrorOf(
        send(reviewApi, f, f.P, { matterId: f.matterId, title: "Cross matter", sourceKind: "vault", documentId })
      ),
      404,
      "not_found"
    )
  })

  it("M20: an executable upload MIME is 415", async () => {
    clearKeys()
    const f = await newFirm()
    expectErr(
      await apiErrorOf(
        send(reviewApi, f, f.P, {
          matterId: f.matterId,
          title: "Exe",
          sourceKind: "upload",
          filename: "payload.exe",
          mimeType: "application/x-msdownload",
          bytesBase64: Buffer.from("MZ").toString("base64"),
        })
      ),
      415,
      "unsupported_media_type"
    )
  })

  it("binds the list cursor to the matter and rejects an unknown cursor", async () => {
    clearKeys()
    const f = await newFirm()
    const first = await send(reviewApi, f, f.P, { matterId: f.matterId, title: "First review", text: RISKY })
    await send(reviewApi, f, f.P, { matterId: f.matterId, title: "Second review", text: RISKY })
    const page = await send(listApi, f, f.P, { matterId: f.matterId, limit: "1" })
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).toEqual(expect.any(String))
    const next = await send(listApi, f, f.P, { matterId: f.matterId, limit: "1", cursor: page.nextCursor })
    expect(next.items).toHaveLength(1)
    expect(next.items[0]?.reviewId).not.toBe(page.items[0]?.reviewId)
    const unknown = encodeCursor(`1.0:${f.matterId}`, "no-such-review-id")
    expectErr(await apiErrorOf(send(listApi, f, f.P, { matterId: f.matterId, cursor: unknown })), 400, "invalid_cursor")
    const otherMatter = uniq("matter")
    await adminDb()
      .collection("matters")
      .doc(otherMatter)
      .set({ firmId: f.firmId, classification: "internal", title: "Other", stage: "pre_filing", status: "open", createdAt: Timestamp.now() })
    await addMember(f.firmId, otherMatter, f.P.uid)
    const foreign = encodeCursor(`1.0:${otherMatter}`, first.reviewId)
    expectErr(await apiErrorOf(send(listApi, f, f.P, { matterId: f.matterId, cursor: foreign })), 400, "invalid_cursor")
  })

  it("refuses a reviewContract replay after a clearance drop or a membership removal, with no contract text", async () => {
    clearKeys()
    const f = await newFirm()
    const key = randomUUID()
    const payload = { matterId: f.matterId, title: "Replay review", text: RISKY }
    const created = await reviewApi({
      token: f.P.token,
      data: { firmId: f.firmId, ...payload },
      headers: { "idempotency-key": key },
    } as never)
    expect(created.sourceText).toContain("Consultant shall indemnify")
    const replay = await reviewApi({
      token: f.P.token,
      data: { firmId: f.firmId, ...payload },
      headers: { "idempotency-key": key },
    } as never)
    expect(replay.reviewId).toBe(created.reviewId)
    expect((replay as ReviewRead & { reused?: boolean }).reused).toBe(true)

    await adminDb().collection("users").doc(f.P.uid).set({ firmId: f.firmId, role: "partner", clearanceLevel: "public", active: true })
    const afterClearance = await routeReview(f, f.P.token, payload, key)
    expect([403, 404]).toContain(afterClearance.status)
    expect(JSON.stringify(afterClearance.body)).not.toContain("Consultant shall indemnify")
    expect(JSON.stringify(afterClearance.body)).not.toContain(created.sourceText)

    await adminDb()
      .collection("users")
      .doc(f.P.uid)
      .set({ firmId: f.firmId, role: "partner", clearanceLevel: "privileged-restricted", active: true })
    await adminDb().collection("matter_members").doc(`${f.matterId}_${f.P.uid}`).delete()
    const afterMember = await routeReview(f, f.P.token, payload, key)
    expect([403, 404]).toContain(afterMember.status)
    expect(JSON.stringify(afterMember.body)).not.toContain("Consultant shall indemnify")
    expect(JSON.stringify(afterMember.body)).not.toContain(created.sourceText)
  })

  it("refuses a reviewContract replay after the matter's label is raised above the caller's clearance, with no contract text", async () => {
    clearKeys()
    const f = await newFirm()
    const key = randomUUID()
    const payload = { matterId: f.matterId, title: "Raised-label review", text: RISKY }
    const created = await reviewApi({
      token: f.P.token,
      data: { firmId: f.firmId, ...payload },
      headers: { "idempotency-key": key },
    } as never)
    expect(created.sourceText).toContain("Consultant shall indemnify")
    expect(created.memorandumBody).toContain("CONTRACT REVIEW MEMORANDUM")

    await adminDb().collection("users").doc(f.P.uid).set({ firmId: f.firmId, role: "partner", clearanceLevel: "confidential", active: true })
    await adminDb().collection("matters").doc(f.matterId).update({ classification: "privileged" })

    const replay = await routeReview(f, f.P.token, payload, key)
    expect(replay.status).toBe(403)
    expect(replay.body).toEqual({ error: { code: "clearance" } })
    const leaked = JSON.stringify(replay.body)
    expect(leaked).not.toContain("Consultant shall indemnify")
    expect(leaked).not.toContain(created.sourceText)
    expect(leaked).not.toContain(created.memorandumBody)

    expectErr(await apiErrorOf(send(getApi, f, f.P, { reviewId: created.reviewId })), 403, "clearance")
    expectErr(await apiErrorOf(send(reviewApi, f, f.P, { ...payload, title: "Fresh review after raise" })), 403, "clearance")
    expectErr(await apiErrorOf(send(listApi, f, f.P, { matterId: f.matterId })), 403, "clearance")
  })

  it("refuses a reviewContract replay after the matter moves to another firm, with no contract text", async () => {
    clearKeys()
    const f = await newFirm()
    const key = randomUUID()
    const payload = { matterId: f.matterId, title: "Firm-mismatch review", text: RISKY }
    const created = await reviewApi({
      token: f.P.token,
      data: { firmId: f.firmId, ...payload },
      headers: { "idempotency-key": key },
    } as never)
    expect(created.sourceText).toContain("Consultant shall indemnify")

    await adminDb().collection("matters").doc(f.matterId).update({ firmId: uniq("other-firm") })

    const replay = await routeReview(f, f.P.token, payload, key)
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    const leaked = JSON.stringify(replay.body)
    expect(leaked).not.toContain("Consultant shall indemnify")
    expect(leaked).not.toContain(created.sourceText)
    expect(leaked).not.toContain(created.memorandumBody)
  })

  it("compareVersions GET re-checks clearance and membership and never returns the cached instrument", async () => {
    clearKeys()
    const f = await newFirm()
    const left = await send(reviewApi, f, f.P, { matterId: f.matterId, title: "Live compare left", text: RISKY })
    const right = await send(reviewApi, f, f.P, {
      matterId: f.matterId,
      title: "Live compare right",
      text: `1. Indemnity\nEach Party shall indemnify the other against third-party claims.\n`,
    })
    const ok = await send(compareApi, f, f.P, { leftReviewId: left.reviewId, rightReviewId: right.reviewId })
    expect(JSON.stringify(ok)).toContain("Consultant shall indemnify")

    await adminDb().collection("users").doc(f.P.uid).set({ firmId: f.firmId, role: "partner", clearanceLevel: "public", active: true })
    const afterClearance = await routeComparePair(f, f.P.token, left.reviewId, right.reviewId)
    expect([403, 404]).toContain(afterClearance.status)
    expect(JSON.stringify(afterClearance.body)).not.toContain("Consultant shall indemnify")

    await adminDb()
      .collection("users")
      .doc(f.P.uid)
      .set({ firmId: f.firmId, role: "partner", clearanceLevel: "privileged-restricted", active: true })
    await adminDb().collection("matter_members").doc(`${f.matterId}_${f.P.uid}`).delete()
    const afterMember = await routeComparePair(f, f.P.token, left.reviewId, right.reviewId)
    expect([403, 404]).toContain(afterMember.status)
    expect(JSON.stringify(afterMember.body)).not.toContain("Consultant shall indemnify")
  })
})

const reviewRouter = createRouter(ROUTES)

async function routeReview(f: Firm, token: string, data: Record<string, unknown>, key: string) {
  const { res, out } = mockRes()
  await reviewRouter(
    {
      method: "POST",
      path: "/api/d4/contract-reviews/reviewContract",
      headers: {
        authorization: `Bearer ${token}`,
        "x-firm-id": f.firmId,
        "content-type": "application/json",
        "idempotency-key": key,
        "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      },
      body: data,
      rawBody: Buffer.from(JSON.stringify(data)),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}

async function routeComparePair(f: Firm, token: string, leftReviewId: string, rightReviewId: string) {
  const { res, out } = mockRes()
  const query = { leftReviewId, rightReviewId }
  await reviewRouter(
    {
      method: "GET",
      path: "/api/d4/contract-reviews/compareVersions",
      headers: {
        authorization: `Bearer ${token}`,
        "x-firm-id": f.firmId,
        "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      },
      body: {},
      query,
      rawBody: Buffer.from(""),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}
