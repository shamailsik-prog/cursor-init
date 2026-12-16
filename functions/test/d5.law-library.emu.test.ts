import { randomUUID } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { registerLawLibraryLinks, type MemoryStatuteSectionVersion } from "@/services/d5-2/lawLibrary"
import { resetLawLibrarySourceForTests } from "@/services/d5-2/lawLibraryCorpus"
import { apiCall, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const describeEmu = describe.skipIf(!EMULATORS)

describeEmu("D5 law library (Module 34)", () => {
  const savedEnv = process.env.SIKANDER_LAW_LIBRARY_CORPUS
  let sectionId = ""
  let judgmentId = ""
  let privilegedJudgmentId = ""

  beforeEach(async () => {
    process.env.SIKANDER_LAW_LIBRARY_CORPUS = "memory"
    await resetLawLibrarySourceForTests()
    resetRuntimeStoreForTests()
    sectionId = randomUUID()
    judgmentId = randomUUID()
    privilegedJudgmentId = randomUUID()
    const store = getRuntimeStore()
    const sectionRow: MemoryStatuteSectionVersion = {
      sectionId,
      versionNo: 1,
      effectiveFrom: "2099-01-01",
      effectiveTo: null,
      text: "Synthetic 2099 fixture text only.",
      actName: "Synthetic Act 2099",
      statuteId: randomUUID(),
      jurisdiction: "Fixture-Annex",
      sectionTitle: "§ 99 fixture",
    }
    store.sectionVersions.push(sectionRow)
    store.judgments.set(judgmentId, {
      id: judgmentId,
      title: "Synthetic appeal 2099-A",
      benchType: "division",
      citation: "2099 PLD SC 100",
      classification: "confidential",
    })
    store.judgments.set(privilegedJudgmentId, {
      id: privilegedJudgmentId,
      title: "Restricted synthetic 2099",
      benchType: "single",
      citation: "2099 PLD SC 101",
      classification: "privileged-restricted",
    })
    registerLawLibraryLinks(store, [{ sectionId, judgmentId }])
  })

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.SIKANDER_LAW_LIBRARY_CORPUS
    else process.env.SIKANDER_LAW_LIBRARY_CORPUS = savedEnv
  })

  it("browseLibrary returns seeded sections for a partner", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const browse = viaApi<{ items: Array<{ sectionId: string }> }>("browseLibrary")
    const body = await browse(apiCall(token, { firmId, limit: "20" }))
    expect(body.items.some((i) => i.sectionId === sectionId)).toBe(true)
  })

  it("getRelatedJudgments links judgments that cite the section", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const related = viaApi<{ items: Array<{ judgmentId: string; citationHref: string }> }>("getRelatedJudgments")
    const body = await related(apiCall(token, { firmId, sectionId, limit: "10" }))
    expect(body.items).toHaveLength(1)
    expect(body.items[0]!.citationHref).toBe(`/library/citations/${judgmentId}`)
  })

  it("bookmarkAuthority writes a firm bookmark for a statute section uuid", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
    const bookmark = viaApi<{ bookmarkId: string }>("bookmarkAuthority")
    const body = await bookmark(
      apiCall(token, {
        firmId,
        authorityKind: "statute_section",
        authorityId: sectionId,
        note: "Firm precedent pin",
      })
    )
    expect(body.bookmarkId).toMatch(/^[0-9a-f-]{36}$/i)
  })

  it("intern cannot browse the library", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
    const browse = viaApi("browseLibrary")
    await expect(browse(apiCall(token, { firmId }))).rejects.toMatchObject({ status: 403 })
  })

  it("browseLibrary rejects a cross-firm X-Firm-Id", async () => {
    const firmA = uniq("firm")
    const firmB = uniq("firm")
    const { token } = await mintIdToken({ firmId: firmA, role: "partner", clearanceLevel: "privileged" })
    const browse = viaApi("browseLibrary")
    await expect(browse(apiCall(token, { firmId: firmB }))).rejects.toMatchObject({ status: 403, code: "firm_mismatch" })
  })

  it("getRelatedJudgments rejects a cross-firm X-Firm-Id", async () => {
    const firmA = uniq("firm")
    const firmB = uniq("firm")
    const { token } = await mintIdToken({ firmId: firmA, role: "associate", clearanceLevel: "confidential" })
    const related = viaApi("getRelatedJudgments")
    await expect(related(apiCall(token, { firmId: firmB, sectionId }))).rejects.toMatchObject({
      status: 403,
      code: "firm_mismatch",
    })
  })

  it("bookmarkAuthority rejects a cross-firm X-Firm-Id", async () => {
    const firmA = uniq("firm")
    const firmB = uniq("firm")
    const { token } = await mintIdToken({ firmId: firmA, role: "clerk", clearanceLevel: "internal" })
    const bookmark = viaApi("bookmarkAuthority")
    await expect(
      bookmark(
        apiCall(token, {
          firmId: firmB,
          authorityKind: "statute_section",
          authorityId: sectionId,
        })
      )
    ).rejects.toMatchObject({ status: 403, code: "firm_mismatch" })
  })

  it("rejects bad browse and related queries with 400", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged" })
    const browse = viaApi("browseLibrary")
    await expect(browse(apiCall(token, { firmId, actId: "not-a-uuid" }))).rejects.toMatchObject({
      status: 400,
      code: "invalid_act_id",
    })
    await expect(browse(apiCall(token, { firmId, limit: "1e2" }))).rejects.toMatchObject({ status: 400, code: "invalid_query" })
    const related = viaApi("getRelatedJudgments")
    await expect(
      related(
        apiCall(token, {
          firmId,
          sectionId,
          q: "x".repeat(201),
        })
      )
    ).rejects.toMatchObject({ status: 400, code: "invalid_query" })
    await expect(related(apiCall(token, { firmId, sectionId: randomUUID() }))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("bookmarkAuthority returns 404 for slug, html, unknown uuid, and uncleared judgment", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "associate", clearanceLevel: "public" })
    const bookmark = viaApi("bookmarkAuthority")
    const base = { firmId, authorityKind: "citation" as const }
    await expect(bookmark(apiCall(token, { ...base, authorityId: "synthetic-invalid/slug-2099" }))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(bookmark(apiCall(token, { ...base, authorityId: randomUUID() }))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    await expect(
      bookmark(apiCall(token, { ...base, authorityId: "<img src=x onerror=alert(1)>" }))
    ).rejects.toMatchObject({ status: 404, code: "not_found" })
    await expect(bookmark(apiCall(token, { ...base, authorityId: privilegedJudgmentId }))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
    const privileged = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(
      bookmark(apiCall(privileged.token, { ...base, authorityId: privilegedJudgmentId }))
    ).resolves.toMatchObject({ bookmarkId: expect.any(String) })
  })
})