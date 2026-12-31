import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"
const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"
const CITATION = "2099 SCMR 4401"
const SECRET_CITATION = "2099 SCMR 4402"

function hit(id: string, citation: string, classification: CitationHit["classification"], overruled = false): CitationHit {
  return {
    id,
    citation,
    caseTitle: "Synthetic bail",
    court: "Supreme Court",
    year: 2099,
    reporter: "SCMR",
    benchType: "division",
    isLandmark: false,
    isOverruled: overruled,
    classification,
  }
}

function detail(row: CitationHit): CitationDetail {
  return {
    ...row,
    decisionDate: "2099-06-01",
    headnotes: row.isOverruled ? "This ratio is no longer good law." : "Bail under section 497 CrPC.",
    fullText: "Synthetic judgment text.",
    summary: "Synthetic summary.",
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment: row.isOverruled ? "OVERRULED" : "OK",
    overruledBy: row.isOverruled ? "2099 SCMR 9999" : null,
    source: "public_corpus",
    textAvailable: true,
    citingAvailable: true,
    statutesAvailable: true,
    linksAvailable: true,
    citingTruncated: false,
    textCaution: "none",
    confidence: 0.9,
    sourceTrust: "trusted",
  }
}

const rows = [
  detail(hit(PUBLIC_ID, CITATION, "public", true)),
  detail(hit(SECRET_ID, SECRET_CITATION, "privileged")),
]

const citationCorpus: CitationCorpus = {
  source: "public_corpus",
  async search(): Promise<CitationPage> {
    return { source: "public_corpus", items: rows, nextCursor: null }
  },
  async get(input: CitationLookup): Promise<CitationDetail | null> {
    return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
  },
  async landmarks(): Promise<LandmarkPage> {
    return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
  },
}

const generate = viaApi<{
  compendiumId: string
  matterId: string
  authorities: Array<{ citation: string; treatmentFlag: string | null; extract: string | null }>
  classification: string
  filed: boolean
  transmitted: boolean
  version: number
}>("generateCompendium")
const getCmp = viaApi<{
  authorities: Array<{ citation: string }>
  classification: string
  filed: boolean
  transmitted: boolean
}>("getCompendium")
const exportCmp = viaApi<{ filename: string; bytesBase64: string; format: string; filed: boolean }>("exportCompendium")
const listVersions = viaApi<{ items: Array<{ version: number }> }>("listCompendiumVersions")

function call<T>(
  api: (c: never) => Promise<T>,
  token: string,
  data: Record<string, unknown>,
  headers?: Record<string, string>
): Promise<T> {
  return api({ token, data, headers } as never)
}

describe.skipIf(!EMULATORS)("Module 20 Compendium lawyer routes (emulator)", () => {
  afterEach(async () => {
    await resetCitationCorpusForTests()
  })

  async function seed(opts: { noteClass?: string; matterClass?: string } = {}) {
    setCitationCorpusForTests(citationCorpus)
    const firmId = uniq("cmp-firm")
    const matterId = uniq("cmp-matter")
    const noteId = uniq("cmp-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "Compendium firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Synthetic compendium matter", classification: opts.matterClass ?? "internal", status: "open" })
    for (const uid of [partner.uid, associate.uid, intern.uid]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
        firmId,
        matterId,
        userId: uid,
        role: uid === intern.uid ? "intern" : uid === associate.uid ? "associate" : "partner",
        active: true,
      })
    }
    const noteClass = opts.noteClass ?? "internal"
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        proposition: "Whether bail is grantable under section 497?",
        classification: noteClass,
        maxCitationClassification: noteClass,
        matterIds: [matterId],
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: CITATION,
            locator: CITATION,
            score: 80,
            treatment: "OVERRULED",
            treatmentAlert: true,
            classification: "public",
          },
        ],
        removed: [],
        statutes: [],
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("citation_pins")
      .doc(`pin_${noteId}`)
      .set({
        firmId,
        matterId,
        citation: CITATION,
        judgmentId: PUBLIC_ID,
        classification: "internal",
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
      })
    return { firmId, matterId, noteId, partner, associate, intern }
  }

  it("generateCompendium assembles note and pin authorities with corpus extracts and flags overruled", async () => {
    const s = await seed()
    const body = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(body.filed).toBe(false)
    expect(body.transmitted).toBe(false)
    expect(body.authorities.map((row) => row.citation)).toEqual([CITATION])
    expect(body.authorities[0]?.treatmentFlag).toBe("overruled")
    expect(body.authorities[0]?.extract).toBe("This ratio is no longer good law.")
    expect(JSON.stringify(body)).not.toContain("PLD 2020 SC 1")
    const stored = await adminDb().collection("compendiums").doc(body.compendiumId).get()
    expect(stored.data()?.classification).toBe("internal")
    expect(stored.data()?.currentVersion).toBe(1)
  })

  it("get and export return the artefact; PDF and DOCX are real bytes", async () => {
    const s = await seed()
    await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const got = await call(getCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(got.filed).toBe(false)
    expect(got.transmitted).toBe(false)
    expect(got.authorities[0]?.citation).toBe(CITATION)
    const pdf = await call(exportCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    expect(pdf.format).toBe("pdf")
    expect(pdf.filed).toBe(false)
    expect(Buffer.from(pdf.bytesBase64, "base64").subarray(0, 5).toString()).toBe("%PDF-")
    const docx = await call(exportCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "docx" })
    expect(Buffer.from(docx.bytesBase64, "base64").subarray(0, 2).toString()).toBe("PK")
    const versions = await call(listVersions, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(versions.items.map((item) => item.version)).toEqual([1])
  })

  it("cross-firm, outsider, intern, cross-matter and above-clearance are 404 not_found", async () => {
    const s = await seed({ noteClass: "privileged", matterClass: "privileged" })
    const otherFirmId = uniq("other-firm")
    const other = await mintIdToken({ firmId: otherFirmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const outsider = await mintIdToken({ firmId: s.firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const payload = { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId }
    await expect(call(generate, other.token, { firmId: otherFirmId, matterId: s.matterId, noteId: s.noteId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const expect404 = async (token: string) => {
      await expect(call(generate, token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    }
    await expect404(outsider.token)
    await expect404(s.intern.token)
    await expect404(s.associate.token)
    const otherMatter = uniq("other-matter")
    await adminDb().collection("matters").doc(otherMatter).set({
      firmId: s.firmId,
      title: "Other",
      classification: "privileged",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${otherMatter}_${s.partner.uid}`).set({
      firmId: s.firmId,
      matterId: otherMatter,
      userId: s.partner.uid,
      role: "partner",
      active: true,
    })
    await expect(
      call(generate, s.partner.token, { firmId: s.firmId, matterId: otherMatter, noteId: s.noteId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    const written = await call(generate, s.partner.token, payload)
    expect(written.classification).toBe("privileged")
    await expect(call(getCmp, s.associate.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(getCmp, s.intern.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(exportCmp, s.associate.token, { ...payload, format: "pdf" })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("rebuild never lowers stored classification", async () => {
    const s = await seed({ noteClass: "privileged", matterClass: "privileged" })
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(first.classification).toBe("privileged")
    await adminDb().collection("research_notes").doc(s.noteId).update({ classification: "internal" })
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "internal" })
    const again = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId }, {
      "idempotency-key": randomUUID(),
    })
    expect(again.classification).toBe("privileged")
    expect(again.version).toBe(2)
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    expect(stored.data()?.classification).toBe("privileged")
  })

  it("F09: generateCompendium same-key replay is redacted after clearance drop or membership removal", async () => {
    const s = await seed()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async (token: string) => {
      const { res, out } = mockRes()
      const body = { matterId: s.matterId, noteId: s.noteId }
      await router(
        {
          method: "POST",
          path: "/api/d5/compendium/generateCompendium",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.44",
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
    expect(JSON.stringify(first.body)).toContain(CITATION)
    const replay = await post(s.partner.token)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ redacted: true, reused: true, matterId: s.matterId, noteId: s.noteId })
    expect((replay.body as { authorities?: unknown }).authorities).toBeUndefined()
    expect(JSON.stringify(replay.body)).not.toContain(CITATION)
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "public" })
    const lowered = await post(s.partner.token)
    expect(lowered.status).toBe(403)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("clearance")
    expect(JSON.stringify(lowered.body)).not.toContain(CITATION)
    await adminDb().collection("users").doc(s.partner.uid).update({ clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const removed = await post(s.partner.token)
    expect(removed.status).toBe(404)
    expect((removed.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(removed.body)).not.toContain(CITATION)
  })

  it("every Compendium route sends Cache-Control no-store", async () => {
    const s = await seed()
    await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const router = createRouter(ROUTES)
    const routes = ROUTES.filter((route) => route.path.startsWith("/api/d5/compendium"))
    expect(routes).toHaveLength(4)
    for (const route of routes) {
      const isGet = route.method === "GET"
      const { res, out } = mockRes()
      const body: Record<string, string> = { matterId: s.matterId, noteId: s.noteId }
      if (route.path.includes("exportCompendium")) body.format = "pdf"
      await router(
        {
          method: route.method,
          path: route.path,
          headers: {
            authorization: `Bearer ${s.partner.token}`,
            "x-firm-id": s.firmId,
            "content-type": "application/json",
            "idempotency-key": isGet ? "" : randomUUID(),
            "x-forwarded-for": "198.51.100.45",
          },
          body: isGet ? {} : body,
          query: isGet ? body : undefined,
          rawBody: Buffer.from(isGet ? "" : JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      expect(out.headers["cache-control"]).toBe("no-store")
      expect(out.status).toBe(200)
    }
  })
})
