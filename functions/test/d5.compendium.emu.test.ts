import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminAuth, adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { compendiumVersionId } from "../src/d5/compendium/ids"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"
const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"
const REMOVED_ID = "44444444-4444-4444-8444-444444444444"
const CITATION = "2099 SCMR 4401"
const SECRET_CITATION = "2099 SCMR 4402"
const REMOVED_CITATION = "2099 SCMR 4404"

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

type AuthorityRow = {
  citation: string
  treatmentFlag: string | null
  extract: string | null
  locator: string
  corpusId: string | null
}
type NoteRow = {
  proposition: string
  leadingAuthority: string | null
  settledPosition: string | null
  area: string | null
  forum: string | null
  removed: Array<{ citation: string }>
  statutes: Array<{ line: string | null }>
  limitations: string[]
}
const generate = viaApi<{
  compendiumId: string
  matterId: string
  authorities: AuthorityRow[]
  note: NoteRow
  classification: string
  filed: boolean
  transmitted: boolean
  version: number
}>("generateCompendium")
const getCmp = viaApi<{
  authorities: AuthorityRow[]
  note: NoteRow
  classification: string
  filed: boolean
  transmitted: boolean
}>("getCompendium")
const exportCmp = viaApi<{ filename: string; bytesBase64: string; format: string; filed: boolean; transmitted: boolean }>("exportCompendium")
const listVersions = viaApi<{ items: Array<{ version: number }> }>("listCompendiumVersions")

function call<T>(
  api: (c: never) => Promise<T>,
  token: string,
  data: Record<string, unknown>,
  headers?: Record<string, string>
): Promise<T> {
  return api({ token, data, headers } as never)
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
    for (const row of body.authorities) {
      const rec = row as { corpusId?: string | null; locator?: string; extract?: string | null }
      const grounded = Boolean(rec.corpusId && rec.corpusId.trim() !== "")
      expect(grounded || (rec.extract ?? "").includes("[REQUIRES VERIFICATION]")).toBe(true)
    }
    expect(JSON.stringify(body)).not.toContain("PLD 2020 SC 1")
    const stored = await adminDb().collection("compendiums").doc(body.compendiumId).get()
    expect(stored.data()?.classification).toBe("internal")
    expect(stored.data()?.currentVersion).toBe(1)
  })

  it("grounds every authority to a corpus id, or marks [REQUIRES VERIFICATION]", async () => {
    const s = await seed()
    await adminDb()
      .collection("research_notes")
      .doc(s.noteId)
      .update({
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
          {
            citationNo: 3,
            citation: "ungrounded-synth-2099",
            locator: "",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "internal",
          },
        ],
      })
    const body = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(body.authorities.length).toBeGreaterThanOrEqual(2)
    for (const row of body.authorities) {
      const rec = row as { corpusId?: string | null; locator?: string | null; extract?: string | null }
      const grounded = Boolean(rec.corpusId && rec.corpusId.trim() !== "")
      if (!grounded) {
        expect(rec.extract ?? "").toContain("[REQUIRES VERIFICATION]")
        expect(rec.locator).toBe("[REQUIRES VERIFICATION]")
      }
    }
    const synth = body.authorities.find((row) => row.citation === "ungrounded-synth-2099")
    expect(synth).toBeTruthy()
    expect(synth?.extract ?? "").toContain("[REQUIRES VERIFICATION]")
    expect(synth?.locator).toBe("[REQUIRES VERIFICATION]")
    expect(body.filed).toBe(false)
    expect(body.transmitted).toBe(false)
  })

  it("marks unresolved citation-like note prose and unverified pin locators in JSON", async () => {
    const s = await seed()
    await adminDb()
      .collection("research_notes")
      .doc(s.noteId)
      .update({
        proposition: "Whether PLD 2099 SC 77 still governs bail under section 497?",
        leadingAuthority: "PLD 2099 SC 77",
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
      })
    await adminDb()
      .collection("citation_pins")
      .doc(`pin_unverified_${s.noteId}`)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        citation: "2099 CLC 12",
        classification: "internal",
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
      })
    const body = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(body.note.proposition).toContain("[REQUIRES VERIFICATION]")
    expect(body.note.proposition).toContain("PLD 2099 SC 77")
    expect(body.note.leadingAuthority ?? "").toContain("[REQUIRES VERIFICATION]")
    const pin = body.authorities.find((row) => row.citation === "2099 CLC 12")
    expect(pin).toBeTruthy()
    expect(pin?.locator).toBe("[REQUIRES VERIFICATION]")
    expect(pin?.extract ?? "").toContain("[REQUIRES VERIFICATION]")
    const got = await call(getCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got)).toContain("[REQUIRES VERIFICATION]")
    expect(got.note.proposition).toContain("[REQUIRES VERIFICATION]")
  })

  it("marks settledPosition, statutes.line, limitations, area and forum on generate", async () => {
    const s = await seed()
    await adminDb()
      .collection("research_notes")
      .doc(s.noteId)
      .update({
        settledPosition: "The High Court applied 2099 YLR 3333.",
        area: "Bail. PLD 2099 Lah 2222.",
        forum: "Lahore. 2099 SCMR 1212.",
        limitations: ["Do not treat 2099 PLD 7777 as settled."],
        statutes: [{ reference: "s. 497 CrPC", line: "As read with 2099 CLC 88." }],
      })
    const body = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(body.note.settledPosition).toContain("[REQUIRES VERIFICATION]")
    expect(body.note.area).toContain("[REQUIRES VERIFICATION]")
    expect(body.note.forum).toContain("[REQUIRES VERIFICATION]")
    expect(body.note.limitations.join(" ")).toContain("[REQUIRES VERIFICATION]")
    expect(body.note.statutes[0]?.line).toContain("[REQUIRES VERIFICATION]")
    const pdf = await call(exportCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    const pdfText = Buffer.from(pdf.bytesBase64, "base64").toString("utf8")
    expect(pdfText).toContain("[REQUIRES VERIFICATION]")
    expect(pdfText).toContain("2099 YLR 3333")
  })

  it("filters a removed citation whose live corpus label exceeds caller clearance on get and export", async () => {
    const s = await seed()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    const stamped = {
      ...note,
      removed: [{ citation: REMOVED_CITATION, classification: "confidential", corpusId: REMOVED_ID, reason: null }],
    }
    await adminDb().collection("compendiums").doc(first.compendiumId).update({ note: stamped })
    await adminDb()
      .collection("compendium_versions")
      .doc(compendiumVersionId(first.compendiumId, first.version))
      .update({ note: stamped })
    const raised: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: rows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === REMOVED_ID || input.citation === REMOVED_CITATION) {
          return detail(hit(REMOVED_ID, REMOVED_CITATION, "privileged"))
        }
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(raised)
    const got = await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got.note.removed)).not.toContain(REMOVED_CITATION)
    const pdf = await call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8")).not.toContain(REMOVED_CITATION)
    const docx = await call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "docx" })
    expect(Buffer.from(docx.bytesBase64, "base64").toString("utf8")).not.toContain(REMOVED_CITATION)
    const listed = await call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(listed.items.map((row) => row.version)).toEqual([])
    const partnerGot = await call(getCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(partnerGot.note.removed)).toContain(REMOVED_CITATION)
    const partnerList = await call(listVersions, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(partnerList.items.map((row) => row.version)).toEqual([1])
  })

  it("filters a removed citation with no corpusId whose stored marker suffix would otherwise miss the live lookup", async () => {
    const s = await seed()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    const stamped = {
      ...note,
      removed: [
        {
          citation: `${REMOVED_CITATION} [REQUIRES VERIFICATION]`,
          classification: "confidential",
          corpusId: null,
          reason: null,
        },
      ],
    }
    await adminDb().collection("compendiums").doc(first.compendiumId).update({ note: stamped })
    const raised: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: rows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.citation === REMOVED_CITATION || input.id === REMOVED_ID) {
          return detail(hit(REMOVED_ID, REMOVED_CITATION, "privileged"))
        }
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(raised)
    const got = await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got.note.removed)).not.toContain(REMOVED_CITATION)
    const pdf = await call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8")).not.toContain(REMOVED_CITATION)
  })

  it("filters a legacy removed row with labels stripped and no corpusId on get and export", async () => {
    const s = await seed()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    const stamped = { ...note, removed: [{ citation: REMOVED_CITATION }] }
    await adminDb().collection("compendiums").doc(first.compendiumId).update({ note: stamped })
    const got = await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got.note.removed)).not.toContain(REMOVED_CITATION)
    const pdf = await call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8")).not.toContain(REMOVED_CITATION)
    const partnerGot = await call(getCmp, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(partnerGot.note.removed)).toContain(REMOVED_CITATION)
  })

  it("omits a version whose authorities exist and maxCitationClassification is missing", async () => {
    const s = await seed()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    await adminDb()
      .collection("compendium_versions")
      .doc(compendiumVersionId(first.compendiumId, 2))
      .set({
        firmId: s.firmId,
        compendiumId: first.compendiumId,
        matterId: s.matterId,
        version: 2,
        author: s.partner.uid,
        classification: "confidential",
        authorities: [{ citation: CITATION, classification: "confidential" }],
        createdAt: Timestamp.now(),
        changedFields: ["authorities"],
      })
    await adminDb().collection("compendiums").doc(first.compendiumId).update({ currentVersion: 2 })
    const listed = await call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(listed.items.map((row) => row.version)).toEqual([1])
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
    expect(pdf.transmitted).toBe(false)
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
    const loweredToken = await tokenAfterClearanceDrop(s.partner.uid, s.partner.email, {
      firmId: s.firmId,
      role: "partner",
      clearanceLevel: "public",
    })
    const lowered = await post(loweredToken)
    // F09 `once` replayAccess: stored classification exceeds caller → 403 clearance (Module 18 N2).
    // Membership revoke below is 404. Both return no authorities.
    expect(lowered.status).toBe(403)
    expect((lowered.body as { error?: { code?: string } }).error?.code).toBe("clearance")
    expect(JSON.stringify(lowered.body)).not.toContain(CITATION)
    expect((lowered.body as { authorities?: unknown }).authorities).toBeUndefined()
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
    const removed = await post(restoredToken)
    expect(removed.status).toBe(404)
    expect((removed.body as { error?: { code?: string } }).error?.code).toBe("not_found")
    expect(JSON.stringify(removed.body)).not.toContain(CITATION)
    expect((removed.body as { authorities?: unknown }).authorities).toBeUndefined()
  })

  it("withdrawing a privileged citation then rebuilding 404s a confidential reader on get, list, export, and Firestore", async () => {
    let privilegedVisible = true
    const withdrawnCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: rows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.id === SECRET_ID && !privilegedVisible) return null
        if (input.citation === SECRET_CITATION && !privilegedVisible) return null
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(withdrawnCorpus)
    const s = await seed()
    setCitationCorpusForTests(withdrawnCorpus)
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(first.classification).toBe("internal")
    await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    await adminDb()
      .collection("research_notes")
      .doc(s.noteId)
      .update({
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
          {
            citationNo: 2,
            corpusId: SECRET_ID,
            citation: SECRET_CITATION,
            locator: SECRET_CITATION,
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
          },
        ],
      })
    privilegedVisible = false
    const rebuilt = await call(
      generate,
      s.partner.token,
      { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId },
      { "idempotency-key": randomUUID() }
    )
    expect(rebuilt.classification).toBe("privileged")
    expect(rebuilt.version).toBe(2)
    const payload = { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId }
    await expect(call(getCmp, s.associate.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(listVersions, s.associate.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(exportCmp, s.associate.token, { ...payload, format: "pdf" })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const { readFileSync } = await import("node:fs")
    const { resolve } = await import("node:path")
    const { assertFails, initializeTestEnvironment } = await import("@firebase/rules-unit-testing")
    const { doc, getDoc, setDoc } = await import("firebase/firestore")
    const rules = readFileSync(resolve(__dirname, "../../firestore.rules"), "utf8")
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    const rulesEnv = await initializeTestEnvironment({
      projectId: "demo-sikander",
      firestore: { rules, host, port: Number(port) },
    })
    await rulesEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", s.firmId), { firmId: s.firmId, mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", s.associate.uid), {
        firmId: s.firmId,
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
    })
    const associateDb = rulesEnv
      .authenticatedContext(s.associate.uid, { firmId: s.firmId, role: "associate", clearanceLevel: "confidential" })
      .firestore()
    await assertFails(getDoc(doc(associateDb, "compendiums", first.compendiumId)))
    await rulesEnv.cleanup()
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
