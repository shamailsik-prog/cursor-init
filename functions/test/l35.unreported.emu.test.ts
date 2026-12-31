/**
 * L3.5 unreported-judgment routes. Synthetic data only. No provider keys.
 */
import { randomUUID } from "node:crypto"
import { inflateRawSync } from "node:zlib"
import { afterEach, describe, expect, it } from "vitest"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { adminAuth, adminDb } from "../src/admin"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { openUnreportedCursor, sealUnreportedCursor, unreportedQueryHash } from "../src/d5/unreported/cursor"
import { unreportedSearchTestSeam } from "../src/d5/unreported/ops"
import { idempotencyDocId } from "../src/http/idempotency"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

const extract = viaApi<{
  parties: string[]
  court: string | null
  caseNumber: string | null
  source: string
  verification: string
}>("extractJudgmentMeta")
const upload = viaApi<{
  judgmentId: string
  source: string
  matterId: string | null
  classification: string
  duplicate: boolean
}>("uploadUnreported")
const getOne = viaApi<{
  judgmentId: string
  source: string
  classification: string
  text: string
  matterId: string | null
}>("getUnreported")
const search = viaApi<{
  filter: string
  unreported: Array<{ judgmentId: string; source: string; classification: string; excerpt: string }>
  reported: Array<{ source: string; id: string }>
  reportedUnavailable: string | null
  truncated: boolean
  nextCursor: string | null
  hint: string | null
}>("searchWithSourceFilter")
const exportCite = viaApi<{
  format: string
  bytesBase64: string
  citation: string
  verification: string
  classification: string
}>("exportUnreportedCitation")

function call<T>(api: (c: never) => Promise<T>, token: string, data: Record<string, unknown>): Promise<T> {
  return api({ token, data } as never)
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
        "x-forwarded-for": `10.35.0.${Math.floor(Math.random() * 200) + 1}`,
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

const JUDGMENT = [
  "Ali Khan versus State",
  "IN THE LAHORE HIGH COURT",
  "Crl. Appeal No. 12 of 2024",
  "Dated: 31st December, 2024",
  "CORAM: Hon'ble Mr. Justice Synthetic",
  "JUDGMENT",
  "This synthetic unreported text discusses bail under section 497.",
].join("\n")

async function seed() {
  const firmId = uniq("ur-firm")
  const otherFirm = uniq("ur-other")
  const matterId = uniq("ur-matter")
  const otherMatter = uniq("ur-matter-b")
  await adminDb().collection("firms").doc(firmId).set({ name: "Unreported firm", plan: "internal", dataResidency: "PK" })
  await adminDb().collection("firms").doc(otherFirm).set({ name: "Other firm", plan: "internal", dataResidency: "PK" })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const limitedPartner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "internal" })
  const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
  const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
  const foreign = await mintIdToken({ firmId: otherFirm, role: "partner", clearanceLevel: "privileged-restricted" })
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    title: "Synthetic unreported matter",
    classification: "confidential",
    status: "open",
  })
  await adminDb().collection("matters").doc(otherMatter).set({
    firmId,
    title: "Other matter",
    classification: "confidential",
    status: "open",
  })
  for (const user of [partner, limitedPartner, associate, clerk, intern]) {
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${user.uid}`)
      .set({
        firmId,
        matterId,
        userId: user.uid,
        role: user === associate ? "associate" : user === clerk ? "clerk" : user === intern ? "intern" : "partner",
      })
  }
  await adminDb().collection("matter_members").doc(`${otherMatter}_${partner.uid}`).set({
    firmId,
    matterId: otherMatter,
    userId: partner.uid,
    role: "partner",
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
    foreign,
  }
}

function docxXml(bytesBase64: string): string {
  const buf = Buffer.from(bytesBase64, "base64")
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8)
    const compressed = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8")
    const start = offset + 30 + nameLen + extraLen
    const data = buf.subarray(start, start + compressed)
    if (name === "word/document.xml") {
      return (method === 8 ? inflateRawSync(data) : data).toString("utf8")
    }
    offset = start + compressed
  }
  throw new Error("docx missing word/document.xml")
}

function idsInCursor(token: string): string[] {
  const ids: string[] = []
  const encoded = token.includes(".") ? token.slice(0, token.indexOf(".")) : token
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Record<string, unknown>
    if (typeof parsed.a === "string") ids.push(parsed.a)
    if (typeof parsed.id === "string") ids.push(parsed.id)
  } catch {
    /* not JSON */
  }
  return ids
}

async function seedFillers(
  firmId: string,
  createdBy: string,
  count: number,
  opts: { prefix: string; classification: string; needle?: string }
): Promise<string[]> {
  const ids: string[] = []
  const batchSize = 400
  for (let start = 0; start < count; start += batchSize) {
    const batch = adminDb().batch()
    for (let i = start; i < Math.min(count, start + batchSize); i += 1) {
      const id = `${opts.prefix}${String(i).padStart(3, "0")}_${firmId.slice(0, 8)}`
      ids.push(id)
      batch.set(adminDb().collection("unreported_judgments").doc(id), {
        firmId,
        source: "unreported",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: opts.classification,
        title: `Filler ${i}`,
        parties: [],
        court: null,
        decisionDate: null,
        caseNumber: null,
        coram: null,
        plainText: opts.needle ? `${JUDGMENT} ${opts.needle}` : `synthetic filler judgment ${i} without the needle`,
        textHash: `filler-${opts.prefix}-${i}`,
        keywords: ["synthetic", "filler", "judgment"],
        createdBy,
        updatedBy: createdBy,
        createdAt: new Date(),
      })
    }
    await batch.commit()
  }
  return ids
}

describe.skipIf(!EMULATORS)("L3.5 unreported judgments (emulator)", () => {
  afterEach(async () => {
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
      if (process.env[key]) Reflect.deleteProperty(process.env, key)
    }
    delete unreportedSearchTestSeam.scanPage
    delete unreportedSearchTestSeam.maxScanPages
    await resetCitationCorpusForTests()
  })

  it("extracts metadata from paste and tags source = unreported", async () => {
    const s = await seed()
    const meta = await call(extract, s.partner.token, { firmId: s.firmId, kind: "paste", text: JUDGMENT })
    expect(meta.source).toBe("unreported")
    expect(meta.verification).toBe("[REQUIRES VERIFICATION]")
    expect(meta.parties).toEqual(["Ali Khan", "State"])
    expect(meta.court?.toLowerCase()).toContain("lahore high court")
    expect(meta.caseNumber).toMatch(/12 of 2024/)
  })

  it("refuses URL fetch fields with 400 invalid_query", async () => {
    const s = await seed()
    await expect(
      call(extract, s.partner.token, { firmId: s.firmId, kind: "paste", text: JUDGMENT, url: "https://example.test/j" })
    ).rejects.toMatchObject({ status: 400, code: "invalid_query" })
  })

  it("uploads a matter-bound judgment, gets it, searches it, and exports an unreported citation", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.associate.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Synthetic bail judgment",
      classification: "internal",
      text: JUDGMENT,
      parties: ["Ali Khan", "State"],
      court: "Lahore High Court",
      caseNumber: "Crl. Appeal No. 12 of 2024",
    })
    expect(uploaded.source).toBe("unreported")
    expect(uploaded.matterId).toBe(s.matterId)
    expect(uploaded.classification).toBe("confidential")
    const got = await call(getOne, s.associate.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })
    expect(got.source).toBe("unreported")
    expect(got.classification).toBe("confidential")
    expect(got.text).toContain("synthetic unreported text")
    const found = await call(search, s.associate.token, {
      firmId: s.firmId,
      q: "bail",
      filter: "unreported",
      limit: "20",
    })
    expect(found.filter).toBe("unreported")
    expect(found.unreported.some((row) => row.judgmentId === uploaded.judgmentId)).toBe(true)
    expect(found.unreported.every((row) => row.source === "unreported")).toBe(true)
    expect(found.reported).toEqual([])
    const exported = await call(exportCite, s.associate.token, {
      firmId: s.firmId,
      judgmentId: uploaded.judgmentId,
      format: "pdf",
    })
    expect(exported.verification).toBe("[REQUIRES VERIFICATION]")
    expect(exported.citation).toContain("(unreported)")
    expect(exported.citation).toContain("source = unreported")
    expect(exported.citation).not.toMatch(/\bPLD\b/)
    const pdf = Buffer.from(exported.bytesBase64, "base64").toString("latin1")
    expect(pdf).toContain("[REQUIRES VERIFICATION]")
    expect(pdf).toContain("source = unreported")
    expect(pdf).toContain("\\(unreported\\)")
    const docx = await call(exportCite, s.associate.token, {
      firmId: s.firmId,
      judgmentId: uploaded.judgmentId,
      format: "docx",
    })
    const xml = docxXml(docx.bytesBase64)
    expect(xml).toContain("[REQUIRES VERIFICATION]")
    expect(xml).toContain("source = unreported")
  })

  it("requires explicit firm scope and matterId === null for firm-wide; associates cannot write firm-wide", async () => {
    const s = await seed()
    const body = {
      firmId: s.firmId,
      kind: "paste",
      title: "Firm library",
      classification: "internal",
      text: `${JUDGMENT} firm-wide unique ${randomUUID()}`,
    }
    await expect(call(upload, s.partner.token, { ...body, scope: "firm" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_query",
    })
    await expect(call(upload, s.associate.token, { ...body, scope: "firm", matterId: null })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const uploaded = await call(upload, s.partner.token, { ...body, scope: "firm", matterId: null })
    expect(uploaded.matterId).toBeNull()
    expect(uploaded.source).toBe("unreported")
  })

  it("maps above-clearance, cross-matter, intern, clerk and foreign reads to 404 not_found", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Privileged unreported",
      classification: "privileged",
      text: `${JUDGMENT} privileged unique ${randomUUID()}`,
    })
    const denied = [s.limitedPartner, s.clerk, s.intern, s.foreign]
    for (const user of denied) {
      const firm = user === s.foreign ? s.otherFirm : s.firmId
      await expect(call(getOne, user.token, { firmId: firm, judgmentId: uploaded.judgmentId })).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      })
    }
    await expect(
      call(getOne, s.partner.token, { firmId: s.firmId, judgmentId: "no-such-judgment-id-xxxxxxxx" })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const firmWide = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "firm",
      matterId: null,
      title: "Firm privileged",
      classification: "privileged",
      text: `${JUDGMENT} firm privileged unique ${randomUUID()}`,
    })
    await expect(
      call(getOne, s.limitedPartner.token, { firmId: s.firmId, judgmentId: firmWide.judgmentId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("folds a live matter upgrade without reindex and omits the row from search", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.associate.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Live fold",
      classification: "internal",
      text: `${JUDGMENT} livefold unique ${randomUUID()} habeas`,
    })
    const before = await call(getOne, s.associate.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })
    expect(before.classification).toBe("confidential")
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    await expect(call(getOne, s.associate.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const found = await call(search, s.associate.token, { firmId: s.firmId, q: "habeas", filter: "unreported", limit: "20" })
    expect(found.unreported.every((row) => row.judgmentId !== uploaded.judgmentId)).toBe(true)
  })

  it("search both still returns unreported when the reported corpus is unavailable", async () => {
    setCitationCorpusForTests({
      source: "public_corpus",
      search: async () => {
        throw new CorpusUnavailableError("not_configured")
      },
      get: async () => null,
      landmarks: async () => ({ items: [], nextCursor: null, source: "public_corpus", landmarkFlag: "available" }),
    })
    const s = await seed()
    const uploaded = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Both filter",
      classification: "internal",
      text: `${JUDGMENT} bothfilter unique ${randomUUID()} remanding`,
    })
    const found = await call(search, s.partner.token, { firmId: s.firmId, q: "remanding", filter: "both", limit: "20" })
    expect(found.unreported.some((row) => row.judgmentId === uploaded.judgmentId)).toBe(true)
    expect(found.unreported.every((row) => row.source === "unreported")).toBe(true)
    expect(found.reportedUnavailable).toBeTruthy()
    expect(found.reported).toEqual([])
  })

  it("unknown export format is 400 invalid_format, unknown filter is 400 invalid_query", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Format",
      classification: "internal",
      text: `${JUDGMENT} format unique ${randomUUID()}`,
    })
    await expect(
      call(exportCite, s.partner.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId, format: "html" })
    ).rejects.toMatchObject({ status: 400, code: "invalid_format" })
    await expect(
      call(search, s.partner.token, { firmId: s.firmId, q: "bail", filter: "maybe", limit: "10" })
    ).rejects.toMatchObject({ status: 400, code: "invalid_query" })
  })

  it("detects an accessible duplicate without revealing an inaccessible one", async () => {
    const s = await seed()
    const text = `${JUDGMENT} duplicate unique ${randomUUID()}`
    const first = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Dup A",
      classification: "internal",
      text,
    })
    expect(first.duplicate).toBe(false)
    expect(first.judgmentId).toMatch(/^urj_/)
    await expect(
      call(upload, s.partner.token, {
        firmId: s.firmId,
        kind: "paste",
        scope: "matter",
        matterId: s.matterId,
        title: "Dup B",
        classification: "internal",
        text,
      })
    ).rejects.toMatchObject({ status: 409, code: "duplicate" })
    const hiddenText = `${JUDGMENT} hidden unique ${randomUUID()}`
    const hidden = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Hidden privileged",
      classification: "privileged",
      text: hiddenText,
    })
    expect(hidden.classification).toBe("privileged")
    const second = await call(upload, s.limitedPartner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "firm",
      matterId: null,
      title: "Limited copy",
      classification: "internal",
      text: hiddenText,
    })
    expect(second.judgmentId).not.toBe(hidden.judgmentId)
    expect(second.classification).toBe("internal")
  })

  it("F09: upload replay redacts after clearance drop or membership removal", async () => {
    const s = await seed()
    const payload = {
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Replay",
      classification: "internal",
      text: `${JUDGMENT} replay unique ${randomUUID()}`,
    }
    const key = randomUUID()
    const first = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(first.status).toBe(200)
    expect(first.headers["cache-control"]).toBe("no-store")
    const replay = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean; reused?: boolean }).redacted).toBe(true)
    expect((replay.body as { reused?: boolean }).reused).toBe(true)
    expect((replay.body as { judgmentId?: unknown }).judgmentId).toBeUndefined()
    const stored = (await adminDb().collection("idempotency_keys").doc(idempotencyDocId(s.firmId, key)).get()).data()
    expect((stored?.response as { body?: { judgmentId?: string } } | undefined)?.body?.judgmentId).toBe(
      (first.body as { judgmentId?: unknown }).judgmentId
    )
    const lowered = await tokenAfterClearanceDrop(s.associate.uid, s.associate.email, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "public",
    })
    const afterClearance = await routerCall(lowered, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(afterClearance.status).toBe(404)
    expect(JSON.stringify(afterClearance.body)).not.toContain(s.matterId)
    expect(JSON.stringify(afterClearance.body)).not.toContain("confidential")
    expect((afterClearance.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    const restored = await tokenAfterClearanceDrop(s.associate.uid, s.associate.email, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "confidential",
    })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).delete()
    const afterRevoke = await routerCall(restored, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(afterRevoke.status).toBe(404)
    expect(JSON.stringify(afterRevoke.body)).not.toContain(s.matterId)
    expect((afterRevoke.body as { error?: { code?: string } }).error?.code).toBe("not_found")
  })

  it("treats canonical membership (no active field) as active and active:false as denied", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.associate.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Membership",
      classification: "internal",
      text: `${JUDGMENT} member unique ${randomUUID()}`,
    })
    const got = await call(getOne, s.associate.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })
    expect(got.judgmentId).toBe(uploaded.judgmentId)
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: false })
    await expect(call(getOne, s.associate.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("upload and export replay 404 after a live judgment-label raise, with no matterId or classification", async () => {
    const s = await seed()
    const payload = {
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Replay raise",
      classification: "internal",
      text: `${JUDGMENT} replayraise unique ${randomUUID()}`,
    }
    const uploadKey = randomUUID()
    const first = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, uploadKey)
    expect(first.status).toBe(200)
    const judgmentId = (first.body as { judgmentId: string }).judgmentId
    expect(judgmentId).toMatch(/^urj_/)
    const exportKey = randomUUID()
    const exported = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/exportUnreportedCitation",
      { judgmentId, format: "pdf" },
      exportKey
    )
    expect(exported.status).toBe(200)
    await adminDb().collection("unreported_judgments").doc(judgmentId).update({ classification: "privileged" })
    await expect(call(getOne, s.associate.token, { firmId: s.firmId, judgmentId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const uploadReplay = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/uploadUnreported",
      payload,
      uploadKey
    )
    expect(uploadReplay.status).toBe(404)
    expect((uploadReplay.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(uploadReplay.body)).not.toContain(s.matterId)
    expect(JSON.stringify(uploadReplay.body)).not.toContain("privileged")
    expect(JSON.stringify(uploadReplay.body)).not.toContain("confidential")
    expect((uploadReplay.body as { matterId?: unknown }).matterId).toBeUndefined()
    expect((uploadReplay.body as { classification?: unknown }).classification).toBeUndefined()
    const exportReplay = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/exportUnreportedCitation",
      { judgmentId, format: "pdf" },
      exportKey
    )
    expect(exportReplay.status).toBe(404)
    expect((exportReplay.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(exportReplay.body)).not.toContain(s.matterId)
    expect(JSON.stringify(exportReplay.body)).not.toContain("privileged")
    expect((exportReplay.body as { matterId?: unknown }).matterId).toBeUndefined()
    expect((exportReplay.body as { classification?: unknown }).classification).toBeUndefined()
  })

  it("upload and export replay 404 after the judgment is deleted, with no matterId or classification", async () => {
    const s = await seed()
    const payload = {
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Replay delete",
      classification: "internal",
      text: `${JUDGMENT} replaydelete unique ${randomUUID()}`,
    }
    const uploadKey = randomUUID()
    const first = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, uploadKey)
    expect(first.status).toBe(200)
    const judgmentId = (first.body as { judgmentId: string }).judgmentId
    const exportKey = randomUUID()
    const exported = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/exportUnreportedCitation",
      { judgmentId, format: "pdf" },
      exportKey
    )
    expect(exported.status).toBe(200)
    await adminDb().collection("unreported_judgments").doc(judgmentId).delete()
    await expect(call(getOne, s.associate.token, { firmId: s.firmId, judgmentId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const uploadReplay = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/uploadUnreported",
      payload,
      uploadKey
    )
    expect(uploadReplay.status).toBe(404)
    expect((uploadReplay.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(uploadReplay.body)).not.toContain(s.matterId)
    expect((uploadReplay.body as { matterId?: unknown }).matterId).toBeUndefined()
    expect((uploadReplay.body as { classification?: unknown }).classification).toBeUndefined()
    const exportReplay = await routerCall(
      s.associate.token,
      s.firmId,
      "POST",
      "/api/d5/unreported/exportUnreportedCitation",
      { judgmentId, format: "pdf" },
      exportKey
    )
    expect(exportReplay.status).toBe(404)
    expect((exportReplay.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(exportReplay.body)).not.toContain(s.matterId)
    expect((exportReplay.body as { matterId?: unknown }).matterId).toBeUndefined()
    expect((exportReplay.body as { classification?: unknown }).classification).toBeUndefined()
  })

  it("upload replay 404 when membership is present but active is not true", async () => {
    const s = await seed()
    const payload = {
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Replay inactive",
      classification: "internal",
      text: `${JUDGMENT} replayinactive unique ${randomUUID()}`,
    }
    const key = randomUUID()
    const first = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(first.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: false })
    const replay = await routerCall(s.associate.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", payload, key)
    expect(replay.status).toBe(404)
    expect((replay.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(replay.body)).not.toContain(s.matterId)
    expect((replay.body as { matterId?: unknown }).matterId).toBeUndefined()
    expect((replay.body as { classification?: unknown }).classification).toBeUndefined()
  })

  it("unknown kind is 400 invalid_query and does not default to paste", async () => {
    const s = await seed()
    const uploadOut = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/unreported/uploadUnreported", {
      kind: "html",
      scope: "firm",
      matterId: null,
      title: "Unknown kind",
      classification: "internal",
      text: `${JUDGMENT} unknownkind unique ${randomUUID()}`,
    })
    expect(uploadOut.status).toBe(400)
    expect(uploadOut.status).not.toBe(500)
    expect((uploadOut.body as { error?: { code?: string } }).error?.code).toBe("invalid_query")
    const extractOut = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/unreported/extractJudgmentMeta", {
      kind: "url",
      text: JUDGMENT,
    })
    expect(extractOut.status).toBe(400)
    expect(extractOut.status).not.toBe(500)
    expect((extractOut.body as { error?: { code?: string } }).error?.code).toBe("invalid_query")
  })

  it("get of a row whose source is reported is 404 not_found", async () => {
    const s = await seed()
    const judgmentId = `urj_reported_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    await adminDb()
      .collection("unreported_judgments")
      .doc(judgmentId)
      .set({
        firmId: s.firmId,
        source: "reported",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: "internal",
        title: "Reported source",
        parties: [],
        court: null,
        decisionDate: null,
        caseNumber: null,
        coram: null,
        plainText: `${JUDGMENT} reportedsource unique`,
        textHash: "x",
        keywords: ["reportedsource"],
        createdBy: s.partner.uid,
        updatedBy: s.partner.uid,
      })
    await expect(call(getOne, s.partner.token, { firmId: s.firmId, judgmentId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("search omits a firm-wide privileged row from a limited-clearance partner", async () => {
    const s = await seed()
    const needle = `firmpriv${randomUUID().replace(/-/g, "").slice(0, 12)}`
    const uploaded = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "firm",
      matterId: null,
      title: "Firm privileged search",
      classification: "privileged",
      text: `${JUDGMENT} ${needle}`,
    })
    const found = await call(search, s.limitedPartner.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "20",
    })
    expect(found.unreported.every((row) => row.judgmentId !== uploaded.judgmentId)).toBe(true)
    expect(found.unreported.every((row) => row.classification !== "privileged")).toBe(true)
    const asPartner = await call(search, s.partner.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "20",
    })
    expect(asPartner.unreported.some((row) => row.judgmentId === uploaded.judgmentId)).toBe(true)
  })

  it("folds the live matter label on get for a caller who can still read", async () => {
    const s = await seed()
    const uploaded = await call(upload, s.associate.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "matter",
      matterId: s.matterId,
      title: "Fold display",
      classification: "internal",
      text: `${JUDGMENT} folddisplay unique ${randomUUID()}`,
    })
    expect(uploaded.classification).toBe("confidential")
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    const asPartner = await call(getOne, s.partner.token, { firmId: s.firmId, judgmentId: uploaded.judgmentId })
    expect(asPartner.classification).toBe("privileged")
    const found = await call(search, s.partner.token, {
      firmId: s.firmId,
      q: "folddisplay",
      filter: "unreported",
      limit: "20",
    })
    const hit = found.unreported.find((row) => row.judgmentId === uploaded.judgmentId)
    expect(hit?.classification).toBe("privileged")
  })

  it("search finds a readable match beyond 80 earlier document ids", { timeout: 60_000 }, async () => {
    const s = await seed()
    const needle = `scanneedle${randomUUID().replace(/-/g, "").slice(0, 12)}`
    const uploaded = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "firm",
      matterId: null,
      title: "Beyond scan cap",
      classification: "internal",
      text: `${JUDGMENT} ${needle}`,
    })
    const batchSize = 20
    for (let start = 0; start < 90; start += batchSize) {
      const batch = adminDb().batch()
      for (let i = start; i < start + batchSize && i < 90; i += 1) {
        const id = `0filler_${String(i).padStart(3, "0")}_${s.firmId.slice(0, 8)}`
        batch.set(adminDb().collection("unreported_judgments").doc(id), {
          firmId: s.firmId,
          source: "unreported",
          kind: "paste",
          scope: "firm",
          matterId: null,
          classification: "internal",
          title: `Filler ${i}`,
          parties: [],
          court: null,
          decisionDate: null,
          caseNumber: null,
          coram: null,
          plainText: `synthetic filler judgment ${i} without the needle`,
          textHash: `filler-${i}`,
          keywords: ["synthetic", "filler", "judgment"],
          createdBy: s.partner.uid,
          updatedBy: s.partner.uid,
        })
      }
      await batch.commit()
    }
    const found = await call(search, s.partner.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "20",
    })
    expect(found.unreported.some((row) => row.judgmentId === uploaded.judgmentId)).toBe(true)
    expect(found.truncated).toBe(false)
    expect(found.hint).toBeNull()
  })

  it("encrypted cursor may hold a last-scanned hidden id, resume advances, forged and other-caller cursors are 400", async () => {
    const s = await seed()
    unreportedSearchTestSeam.scanPage = 8
    unreportedSearchTestSeam.maxScanPages = 2
    const needle = `cursneedle${randomUUID().replace(/-/g, "").slice(0, 12)}`
    const readableIds = await seedFillers(s.firmId, s.partner.uid, 1, {
      prefix: "00read_",
      classification: "internal",
    })
    const privilegedIds = await seedFillers(s.firmId, s.partner.uid, 16, {
      prefix: "0privfill_",
      classification: "privileged",
    })
    const afterCap = await call(upload, s.partner.token, {
      firmId: s.firmId,
      kind: "paste",
      scope: "firm",
      matterId: null,
      title: "After cap",
      classification: "internal",
      text: `${JUDGMENT} ${needle}`,
    })
    const asAssociate = await call(search, s.associate.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "5",
    })
    expect(asAssociate.truncated).toBe(true)
    expect(asAssociate.unreported.every((row) => row.judgmentId !== afterCap.judgmentId)).toBe(true)
    for (const id of privilegedIds) {
      expect(JSON.stringify(asAssociate)).not.toContain(id)
    }
    expect(asAssociate.unreported.every((row) => !privilegedIds.includes(row.judgmentId))).toBe(true)
    expect(asAssociate.nextCursor).toBeTruthy()
    const leaked = idsInCursor(asAssociate.nextCursor as string)
    expect(leaked.some((id) => privilegedIds.includes(id))).toBe(false)
    expect(asAssociate.nextCursor as string).not.toContain(privilegedIds[0] as string)
    const opened = openUnreportedCursor(asAssociate.nextCursor as string, {
      uid: s.associate.uid,
      firmId: s.firmId,
      q: unreportedQueryHash({ q: needle, matterId: null }),
    })
    expect(privilegedIds.includes(opened.a) || opened.a === readableIds[0]).toBe(true)
    expect(asAssociate.nextCursor as string).not.toContain(opened.a)

    const asPartner = await call(search, s.partner.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "5",
    })
    expect(asPartner.truncated).toBe(true)
    expect(asPartner.nextCursor).toBeTruthy()
    expect(asPartner.unreported.every((row) => row.judgmentId !== afterCap.judgmentId)).toBe(true)
    const firstIds = asPartner.unreported.map((row) => row.judgmentId)
    const resumed = await call(search, s.partner.token, {
      firmId: s.firmId,
      q: needle,
      filter: "unreported",
      limit: "5",
      cursor: asPartner.nextCursor,
    })
    expect(resumed.unreported.some((row) => row.judgmentId === afterCap.judgmentId)).toBe(true)
    expect(resumed.unreported.map((row) => row.judgmentId)).not.toEqual(firstIds)

    const issued = asPartner.nextCursor as string
    const issuedParts = issued.split(".")
    const forgedTag = Buffer.from(issuedParts[2], "base64url")
    forgedTag[0] ^= 0xff
    const forged = await routerCall(s.partner.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
      q: needle,
      filter: "unreported",
      limit: "5",
      cursor: `${issuedParts[0]}.${issuedParts[1]}.${forgedTag.toString("base64url")}`,
    })
    expect(forged.status).toBe(400)
    expect(forged.status).not.toBe(200)
    expect((forged.body as { error?: { code?: string } }).error?.code).toBe("invalid_cursor")

    const otherCaller = await routerCall(s.associate.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
      q: needle,
      filter: "unreported",
      limit: "5",
      cursor: asPartner.nextCursor as string,
    })
    expect(otherCaller.status).toBe(400)
    expect(otherCaller.status).not.toBe(200)
    expect((otherCaller.body as { error?: { code?: string } }).error?.code).toBe("invalid_cursor")

    const unsigned = Buffer.from(JSON.stringify({ sortKey: "scan", id: privilegedIds[0] }), "utf8").toString("base64url")
    const nonReadable = await routerCall(s.associate.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
      q: needle,
      filter: "unreported",
      limit: "5",
      cursor: unsigned,
    })
    expect(nonReadable.status).toBe(400)
    expect(nonReadable.status).not.toBe(200)

    const signedHidden = sealUnreportedCursor({
      uid: s.associate.uid,
      firmId: s.firmId,
      q: unreportedQueryHash({ q: needle, matterId: null }),
      afterId: privilegedIds[0] as string,
    })
    const hiddenResume = await routerCall(
      s.associate.token,
      s.firmId,
      "GET",
      "/api/d5/unreported/searchWithSourceFilter",
      { q: needle, filter: "unreported", limit: "5", cursor: signedHidden }
    )
    expect(hiddenResume.status).toBe(200)
    expect((hiddenResume.body as { error?: { code?: string } }).error?.code).not.toBe("invalid_cursor")
  })

  it("cap with no readable hit still issues an encrypted cursor so paging can continue", async () => {
    const s = await seed()
    unreportedSearchTestSeam.scanPage = 8
    unreportedSearchTestSeam.maxScanPages = 2
    const privilegedIds = await seedFillers(s.firmId, s.partner.uid, 16, {
      prefix: "0onlypriv_",
      classification: "privileged",
    })
    const hidden = await call(search, s.associate.token, {
      firmId: s.firmId,
      q: "bail",
      filter: "unreported",
      limit: "5",
    })
    expect(hidden.truncated).toBe(true)
    expect(hidden.nextCursor).toBeTruthy()
    expect(hidden.hint).toBe("narrow the query")
    expect(JSON.stringify(hidden)).not.toContain(privilegedIds[0])
    expect(idsInCursor(hidden.nextCursor as string)).toEqual([])
    expect(hidden.unreported).toEqual([])
    const opened = openUnreportedCursor(hidden.nextCursor as string, {
      uid: s.associate.uid,
      firmId: s.firmId,
      q: unreportedQueryHash({ q: "bail", matterId: null }),
    })
    expect(privilegedIds).toContain(opened.a)
    const resumed = await routerCall(s.associate.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
      q: "bail",
      filter: "unreported",
      limit: "5",
      cursor: hidden.nextCursor,
    })
    expect(resumed.status).toBe(200)
    expect((resumed.body as { error?: { code?: string } }).error?.code).not.toBe("invalid_cursor")
  })

  it("follow-to-end past the scan cap returns every readable row exactly once", { timeout: 180_000 }, async () => {
    const s = await seed()
    await adminDb().collection("firms").doc(s.firmId).set({ rateLimits: { general: 1000 } }, { merge: true })
    const needle = `l1needle${randomUUID().replace(/-/g, "").slice(0, 12)}`
    const hiddenIds = await seedFillers(s.firmId, s.partner.uid, 2000, {
      prefix: "0h_",
      classification: "privileged",
    })
    const readableIds = await seedFillers(s.firmId, s.partner.uid, 1350, {
      prefix: "1r_",
      classification: "internal",
      needle,
    })
    const seen = new Set<string>()
    let cursor: string | null = null
    let pages = 0
    for (;;) {
      pages += 1
      expect(pages).toBeLessThan(200)
      const page = await routerCall(s.associate.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
        q: needle,
        filter: "unreported",
        limit: "20",
        ...(cursor ? { cursor } : {}),
      })
      expect(page.status).toBe(200)
      expect((page.body as { error?: { code?: string } }).error?.code).not.toBe("invalid_cursor")
      const body = page.body as {
        unreported: Array<{ judgmentId: string; classification: string }>
        nextCursor: string | null
      }
      for (const row of body.unreported) {
        expect(hiddenIds).not.toContain(row.judgmentId)
        expect(row.classification).not.toBe("privileged")
        expect(seen.has(row.judgmentId)).toBe(false)
        seen.add(row.judgmentId)
      }
      if (body.nextCursor) {
        expect(idsInCursor(body.nextCursor).some((id) => hiddenIds.includes(id))).toBe(false)
        cursor = body.nextCursor
        continue
      }
      break
    }
    expect(seen.size).toBe(readableIds.length)
    expect([...seen].sort()).toEqual([...readableIds].sort())
  })

  it("sets Cache-Control no-store on every unreported route", async () => {
    const s = await seed()
    const extractOut = await routerCall(s.partner.token, s.firmId, "POST", "/api/d5/unreported/extractJudgmentMeta", {
      kind: "paste",
      text: JUDGMENT,
    })
    expect(extractOut.headers["cache-control"]).toBe("no-store")
    const searchOut = await routerCall(s.partner.token, s.firmId, "GET", "/api/d5/unreported/searchWithSourceFilter", {
      q: "bail",
      filter: "unreported",
      limit: "5",
    })
    expect(searchOut.headers["cache-control"]).toBe("no-store")
  })
})

