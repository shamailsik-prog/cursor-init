import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { registerLawLibraryLinks } from "@/services/d5-2/lawLibrary"
import { resetLawLibrarySourceForTests } from "@/services/d5-2/lawLibraryCorpus"
import { apiCall, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const describeEmu = describe.skipIf(!EMULATORS)

describeEmu("D5 law library (Module 34)", () => {
  const savedEnv = process.env.SIKANDER_LAW_LIBRARY_CORPUS

  beforeEach(async () => {
    process.env.SIKANDER_LAW_LIBRARY_CORPUS = "memory"
    await resetLawLibrarySourceForTests()
    resetRuntimeStoreForTests()
    const store = getRuntimeStore()
    store.sectionVersions.push({
      sectionId: "ppc-1860/s302",
      versionNo: 1,
      effectiveFrom: "1860-01-01",
      effectiveTo: null,
      text: "Punishment for murder.",
    })
    store.judgments.set("judgment-ppc-302", {
      id: "judgment-ppc-302",
      title: "Bail in murder case",
      benchType: "single",
      citation: "2099 PLD SC 100",
    })
    registerLawLibraryLinks(store, [{ sectionId: "ppc-1860/s302", judgmentId: "judgment-ppc-302" }])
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
    expect(body.items.some((i) => i.sectionId === "ppc-1860/s302")).toBe(true)
  })

  it("getRelatedJudgments links judgments that cite the section", async () => {
    const firmId = uniq("firm")
    const sectionId = "ppc-1860/s302"
    const { token } = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const related = viaApi<{ items: Array<{ judgmentId: string; citationHref: string }> }>("getRelatedJudgments")
    const body = await related(apiCall(token, { firmId, sectionId, limit: "10" }))
    expect(body.items).toHaveLength(1)
    expect(body.items[0]!.citationHref).toBe("/library/citations/judgment-ppc-302")
  })

  it("bookmarkAuthority writes a firm bookmark", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
    const bookmark = viaApi<{ bookmarkId: string }>("bookmarkAuthority")
    const body = await bookmark(
      apiCall(token, {
        firmId,
        authorityKind: "statute_section",
        authorityId: "ppc-1860/s302",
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
    await expect(related(apiCall(token, { firmId: firmB, sectionId: "ppc-1860/s302" }))).rejects.toMatchObject({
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
          authorityId: "ppc-1860/s302",
        })
      )
    ).rejects.toMatchObject({ status: 403, code: "firm_mismatch" })
  })
})