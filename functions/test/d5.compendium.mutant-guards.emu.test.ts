/**
 * Targeted guards for Module 20 mutants. Each test fails if its named guard is disabled.
 */
import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminDb } from "../src/admin"
import { createRouter, ROUTES } from "../src/http/router"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import type { CitationCorpus, CitationLookup } from "../src/d5/citationCorpus"
import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { compendiumId, compendiumVersionId } from "../src/d5/compendium/ids"
import type { CitationDetail, CitationHit, CitationPage, LandmarkPage } from "@/platform/library/citationView"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"
const REMOVED_ID = "44444444-4444-4444-8444-444444444444"
const CITATION = "2099 SCMR 4401"
const SECRET_CITATION = "2099 SCMR 4402"
const REMOVED_CITATION = "2099 SCMR 4404"

function hit(id: string, citation: string, classification: CitationHit["classification"]): CitationHit {
  return {
    id,
    citation,
    caseTitle: "Synthetic bail",
    court: "Supreme Court",
    year: 2099,
    reporter: "SCMR",
    benchType: "division",
    isLandmark: false,
    isOverruled: false,
    classification,
  }
}

function detail(row: CitationHit): CitationDetail {
  return {
    ...row,
    decisionDate: "2099-06-01",
    headnotes: "Bail under section 497 CrPC.",
    fullText: "Synthetic judgment text.",
    summary: "Synthetic summary.",
    petitioner: null,
    respondent: null,
    judgeNames: [],
    casesCited: [],
    citing: [],
    statutes: [],
    aliases: [],
    treatment: "OK",
    overruledBy: null,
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

const rows = [detail(hit(PUBLIC_ID, CITATION, "public")), detail(hit(SECRET_ID, SECRET_CITATION, "privileged"))]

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
  classification: string
  authorities: Array<{ citation: string }>
}>("generateCompendium")
const getCmp = viaApi<{
  classification: string
  authorities: Array<{ citation: string }>
  note: { removed: Array<{ citation: string }> }
}>("getCompendium")
const listVersions = viaApi<{ items: Array<{ version: number }> }>("listCompendiumVersions")
const exportCmp = viaApi<{ filed: boolean; transmitted: boolean; bytesBase64: string }>("exportCompendium")

function call<T>(
  api: (c: never) => Promise<T>,
  token: string,
  data: Record<string, unknown>,
  headers?: Record<string, string>
): Promise<T> {
  return api({ token, data, headers } as never)
}

async function seedPrivileged() {
  setCitationCorpusForTests(citationCorpus)
  const firmId = uniq("cmp-m-firm")
  const matterId = uniq("cmp-m-matter")
  const noteId = uniq("cmp-m-note")
  await adminDb().collection("firms").doc(firmId).set({ name: "Compendium firm", plan: "internal", dataResidency: "PK" })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, title: "Synthetic", classification: "confidential", status: "open" })
  for (const uid of [partner.uid, associate.uid]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
      firmId,
      matterId,
      userId: uid,
      role: uid === associate.uid ? "associate" : "partner",
      active: true,
    })
  }
  await adminDb()
    .collection("research_notes")
    .doc(noteId)
    .set({
      firmId,
      proposition: "Whether bail is grantable under section 497?",
      classification: "privileged",
      maxCitationClassification: "privileged",
      matterIds: [matterId],
      citationsInForce: [
        {
          citationNo: 1,
          corpusId: SECRET_ID,
          citation: SECRET_CITATION,
          locator: SECRET_CITATION,
          score: 80,
          treatment: "OK",
          treatmentAlert: false,
          classification: "privileged",
        },
      ],
      removed: [],
      statutes: [],
      createdBy: partner.uid,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  return { firmId, matterId, noteId, partner, associate }
}

describe.skipIf(!EMULATORS)("Module 20 mutant guards (emulator)", () => {
  afterEach(async () => {
    await resetCitationCorpusForTests()
  })

  async function seedStalePrivilegedMax() {
    const s = await seedPrivileged()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        classification: "confidential",
        maxCitationClassification: "privileged",
        authorities: [
          {
            order: 1,
            source: "research_note",
            corpusId: PUBLIC_ID,
            citation: CITATION,
            court: "Supreme Court",
            decisionDate: "2099-06-01",
            treatment: "OK",
            treatmentFlag: null,
            locator: CITATION,
            extract: "Bail under section 497 CrPC.",
            classification: "public",
          },
        ],
      })
    return s
  }

  it("mutant filter-get guard: getCompendium 404s when stored max exceeds caller clearance", async () => {
    const s = await seedStalePrivilegedMax()
    await expect(call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("mutant filter-list guard: listCompendiumVersions 404s when stored max exceeds caller clearance", async () => {
    const s = await seedStalePrivilegedMax()
    await expect(
      call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("mutant filter-export guard: exportCompendium 404s when stored max exceeds caller clearance", async () => {
    const s = await seedStalePrivilegedMax()
    await expect(
      call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("mutant 404-not-403 guard: intern and outsider are 404 not_found, never 403", async () => {
    const s = await seedPrivileged()
    const intern = await mintIdToken({ firmId: s.firmId, role: "intern", clearanceLevel: "internal" })
    await adminDb().collection("matter_members").doc(`${s.matterId}_${intern.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: intern.uid,
      role: "intern",
      active: true,
    })
    const outsider = await mintIdToken({ firmId: s.firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const payload = { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId }
    await expect(call(generate, intern.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(call(generate, outsider.token, payload)).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("mutant redactReplay guard: same-key replay returns no authorities", async () => {
    const s = await seedPrivileged()
    const router = createRouter(ROUTES)
    const key = randomUUID()
    const post = async () => {
      const { res, out } = mockRes()
      const body = { matterId: s.matterId, noteId: s.noteId }
      await router(
        {
          method: "POST",
          path: "/api/d5/compendium/generateCompendium",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${s.partner.token}`,
            "x-firm-id": s.firmId,
            "idempotency-key": key,
            "x-forwarded-for": "198.51.100.46",
          },
          body,
          rawBody: Buffer.from(JSON.stringify(body)),
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      return out
    }
    const first = await post()
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain(SECRET_CITATION)
    const replay = await post()
    expect(replay.status).toBe(200)
    expect((replay.body as { redacted?: boolean }).redacted).toBe(true)
    expect((replay.body as { authorities?: unknown }).authorities).toBeUndefined()
    expect(JSON.stringify(replay.body)).not.toContain(SECRET_CITATION)
  })

  it("mutant never-lower guard: rebuild keeps privileged after sources drop", async () => {
    const s = await seedPrivileged()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(first.classification).toBe("privileged")
    await adminDb().collection("research_notes").doc(s.noteId).update({
      classification: "internal",
      maxCitationClassification: "internal",
      citationsInForce: [],
    })
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "internal" })
    const again = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId }, {
      "idempotency-key": randomUUID(),
    })
    expect(again.classification).toBe("privileged")
  })

  it("mutant unresolved-row guard: withdrawn privileged citation elevates stored max", async () => {
    let privilegedVisible = true
    const withdrawnCorpus: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: rows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if ((input.id === SECRET_ID || input.citation === SECRET_CITATION) && !privilegedVisible) return null
        return rows.find((row) => row.id === input.id || row.citation === input.citation) ?? null
      },
      async landmarks(): Promise<LandmarkPage> {
        return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
      },
    }
    setCitationCorpusForTests(withdrawnCorpus)
    const firmId = uniq("cmp-w-firm")
    const matterId = uniq("cmp-w-matter")
    const noteId = uniq("cmp-w-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "Compendium firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb().collection("matters").doc(matterId).set({ firmId, title: "Synthetic", classification: "internal", status: "open" })
    for (const uid of [partner.uid, associate.uid]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
        firmId,
        matterId,
        userId: uid,
        role: uid === associate.uid ? "associate" : "partner",
        active: true,
      })
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        proposition: "Whether bail is grantable under section 497?",
        classification: "internal",
        maxCitationClassification: "internal",
        matterIds: [matterId],
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: CITATION,
            locator: CITATION,
            score: 80,
            treatment: "OK",
            treatmentAlert: false,
            classification: "public",
          },
        ],
        removed: [],
        statutes: [],
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    const first = await call(generate, partner.token, { firmId, matterId, noteId })
    expect(first.classification).toBe("internal")
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .update({
        citationsInForce: [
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
    const rebuilt = await call(generate, partner.token, { firmId, matterId, noteId }, { "idempotency-key": randomUUID() })
    expect(rebuilt.classification).toBe("privileged")
    await expect(call(getCmp, associate.token, { firmId, matterId, noteId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  async function seedCleared() {
    setCitationCorpusForTests(citationCorpus)
    const firmId = uniq("cmp-c-firm")
    const matterId = uniq("cmp-c-matter")
    const noteId = uniq("cmp-c-note")
    await adminDb().collection("firms").doc(firmId).set({ name: "Compendium firm", plan: "internal", dataResidency: "PK" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, title: "Synthetic", classification: "confidential", status: "open" })
    for (const uid of [partner.uid, associate.uid]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
        firmId,
        matterId,
        userId: uid,
        role: uid === associate.uid ? "associate" : "partner",
        active: true,
      })
    }
    await adminDb()
      .collection("research_notes")
      .doc(noteId)
      .set({
        firmId,
        proposition: "Whether bail is grantable under section 497?",
        classification: "confidential",
        maxCitationClassification: "confidential",
        matterIds: [matterId],
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: PUBLIC_ID,
            citation: CITATION,
            locator: CITATION,
            score: 80,
            treatment: "OK",
            treatmentAlert: false,
            classification: "public",
          },
        ],
        removed: [],
        statutes: [],
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    return { firmId, matterId, noteId, partner, associate }
  }

  it("mutant list-row-max guard: listCompendiumVersions omits a version whose stored max exceeds caller clearance", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const id = first.compendiumId
    await adminDb()
      .collection("compendium_versions")
      .doc(compendiumVersionId(id, 2))
      .set({
        firmId: s.firmId,
        compendiumId: id,
        matterId: s.matterId,
        noteId: s.noteId,
        version: 2,
        author: s.partner.uid,
        classification: "confidential",
        maxCitationClassification: "privileged",
        authorities: [{ citation: SECRET_CITATION, classification: "privileged" }],
        createdAt: Timestamp.now(),
        changedFields: ["authorities"],
      })
    await adminDb().collection("compendiums").doc(id).update({ currentVersion: 2 })
    const listed = await call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(listed.items.map((row) => row.version)).toEqual([1])
  })

  it("mutant require-max guard: getCompendium 404s when authorities exist and maxCitationClassification is missing", async () => {
    const s = await seedCleared()
    const id = compendiumId(s.firmId, s.matterId, s.noteId)
    await adminDb()
      .collection("compendiums")
      .doc(id)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        noteId: s.noteId,
        classification: "confidential",
        currentVersion: 1,
        authorities: [{ citation: CITATION, classification: "confidential", corpusId: PUBLIC_ID }],
        note: { proposition: "Whether bail is grantable under section 497?" },
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await expect(call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(
      call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("mutant list-row-missing-max guard: listCompendiumVersions omits a version whose authorities exist and max is missing", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const id = first.compendiumId
    await adminDb()
      .collection("compendium_versions")
      .doc(compendiumVersionId(id, 2))
      .set({
        firmId: s.firmId,
        compendiumId: id,
        matterId: s.matterId,
        noteId: s.noteId,
        version: 2,
        author: s.partner.uid,
        classification: "confidential",
        authorities: [{ citation: CITATION, classification: "confidential" }],
        createdAt: Timestamp.now(),
        changedFields: ["authorities"],
      })
    await adminDb().collection("compendiums").doc(id).update({ currentVersion: 2 })
    const listed = await call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(listed.items.map((row) => row.version)).toEqual([1])
  })

  it("mutant list-row-class guard: listCompendiumVersions omits a version whose classification exceeds caller clearance", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const id = first.compendiumId
    await adminDb()
      .collection("compendium_versions")
      .doc(compendiumVersionId(id, 2))
      .set({
        firmId: s.firmId,
        compendiumId: id,
        matterId: s.matterId,
        noteId: s.noteId,
        version: 2,
        author: s.partner.uid,
        classification: "privileged",
        createdAt: Timestamp.now(),
        changedFields: ["authorities"],
      })
    await adminDb().collection("compendiums").doc(id).update({ currentVersion: 2 })
    const listed = await call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(listed.items.map((row) => row.version)).toEqual([1])
  })

  it("mutant removed-live guard: getCompendium omits a removed citation whose live label exceeds caller clearance", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        note: {
          ...note,
          removed: [{ citation: REMOVED_CITATION, classification: "confidential", corpusId: REMOVED_ID, reason: null }],
        },
      })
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
  })

  it("mutant x7 strip-marker guard: getCompendium omits a marked removed citation whose live label exceeds clearance", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        note: {
          ...note,
          removed: [
            {
              citation: `${REMOVED_CITATION} [REQUIRES VERIFICATION]`,
              classification: "confidential",
              corpusId: null,
              reason: null,
            },
          ],
        },
      })
    const raised: CitationCorpus = {
      source: "public_corpus",
      async search(): Promise<CitationPage> {
        return { source: "public_corpus", items: rows, nextCursor: null }
      },
      async get(input: CitationLookup): Promise<CitationDetail | null> {
        if (input.citation === `${REMOVED_CITATION} [REQUIRES VERIFICATION]`) {
          return detail(hit(REMOVED_ID, input.citation, "public"))
        }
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
  })

  it("mutant x8 removed-unresolved guard: getCompendium omits a no-corpusId removed citation that the corpus cannot resolve", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        note: {
          ...note,
          removed: [{ citation: REMOVED_CITATION, classification: "confidential", corpusId: null, reason: null }],
        },
      })
    const got = await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got.note.removed)).not.toContain(REMOVED_CITATION)
  })

  it("mutant x9 removed-bare guard: getCompendium omits a legacy removed row with labels stripped", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        note: { ...note, removed: [{ citation: REMOVED_CITATION }] },
      })
    const got = await call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    expect(JSON.stringify(got.note.removed)).not.toContain(REMOVED_CITATION)
  })

  it("mutant y11 list-live-auth guard: listCompendiumVersions 404s when live parent authorities exceed clearance", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: [
          {
            order: 1,
            source: "research_note",
            corpusId: SECRET_ID,
            citation: SECRET_CITATION,
            court: "Supreme Court",
            decisionDate: "2099-06-01",
            treatment: "OK",
            treatmentFlag: null,
            locator: SECRET_CITATION,
            extract: "Synthetic extract.",
            classification: "confidential",
          },
        ],
      })
    await expect(call(getCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(
      call(listVersions, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  it("mutant y14 export-present guard: exportCompendium omits a no-corpusId removed citation", async () => {
    const s = await seedCleared()
    const first = await call(generate, s.partner.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    const stored = await adminDb().collection("compendiums").doc(first.compendiumId).get()
    const note = stored.data()?.note as Record<string, unknown>
    await adminDb()
      .collection("compendiums")
      .doc(first.compendiumId)
      .update({
        note: { ...note, removed: [{ citation: REMOVED_CITATION }] },
      })
    const pdf = await call(exportCmp, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8")).not.toContain(REMOVED_CITATION)
  })

  it("mutant pin-clearance guard: generateCompendium does not return a pin above caller clearance", async () => {
    const s = await seedCleared()
    await adminDb().collection("research_notes").doc(s.noteId).update({ citationsInForce: [] })
    await adminDb()
      .collection("citation_pins")
      .doc(`pin_secret_${s.noteId}`)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        citation: SECRET_CITATION,
        judgmentId: SECRET_ID,
        classification: "privileged",
        createdBy: s.partner.uid,
        createdAt: Timestamp.now(),
      })
    await expect(
      call(generate, s.associate.token, { firmId: s.firmId, matterId: s.matterId, noteId: s.noteId })
    ).resolves.toMatchObject({
      authorities: expect.not.arrayContaining([expect.objectContaining({ citation: SECRET_CITATION })]),
    })
  })
})
