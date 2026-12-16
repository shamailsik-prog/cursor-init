/**
 * Module 34 law-library routes through the HTTP router with Postgres corpus (not adapter-only).
 */
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { higherClassification } from "@/platform/p1/types"
import { resetLawLibrarySourceForTests } from "@/services/d5-2/lawLibraryCorpus"
import { ApiError, apiCall, viaApi } from "./api"
import { type CorpusDb, createCorpusDb, withCorpusReaderEnv } from "./corpusPg"
import { seedLawLibraryPgCorpus } from "./d5.law-library.pg-fixture"
import { EMULATORS, mintIdToken, uniq } from "./emu"

if (!EMULATORS) {
  throw new Error(
    "law-library PG HTTP e2e needs Auth and Firestore emulators: include in `npm run test:f05-authority`"
  )
}

if (!process.env.F05_AUTHORITY_SUITE && !process.env.SIKANDER_POSTGRES_URL) {
  throw new Error("law-library PG HTTP e2e needs F05_AUTHORITY_SUITE=1 or SIKANDER_POSTGRES_URL")
}

let db: CorpusDb | undefined
let restoreEnv: () => void
let sectionId = ""
let judgmentId = ""
let orphanSectionId = ""

beforeAll(async () => {
  db = await createCorpusDb("lawlibhttp")
  const seed = await seedLawLibraryPgCorpus(db)
  sectionId = seed.sectionId
  judgmentId = seed.judgmentId
  orphanSectionId = seed.orphanSectionId
  restoreEnv = withCorpusReaderEnv(db)
  process.env.SIKANDER_LAW_LIBRARY_CORPUS = "postgres"
  await resetLawLibrarySourceForTests()
}, 180_000)

afterAll(async () => {
  restoreEnv?.()
  await resetLawLibrarySourceForTests().catch(() => undefined)
  await db?.drop()
})

describe("Law library PG via HTTP (Module 34)", () => {
  it("browseLibrary returns 200 for allowed roles", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "partner", clearanceLevel: "public" })
    const browse = viaApi<{ items: Array<{ sectionId: string }> }>("browseLibrary")
    const body = await browse(apiCall(token, { firmId, limit: "20", q: "Synthetic" }))
    expect(body.items.some((i) => i.sectionId === sectionId)).toBe(true)
  })

  it("browseLibrary search handles LIKE metacharacters without 503", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "associate", clearanceLevel: "internal" })
    const browse = viaApi<{ items: unknown[] }>("browseLibrary")
    for (const q of ["synthetic", "100%", "a_b", "trail\\"]) {
      await expect(browse(apiCall(token, { firmId, limit: "10", q }))).resolves.toMatchObject({ items: expect.any(Array) })
    }
    const exact = await browse(apiCall(token, { firmId, limit: "50", q: "Synthetic module 34" }))
    expect(exact.items.length).toBeGreaterThanOrEqual(1)
  })

  it("getRelatedJudgments returns 200 with linked judgments and 404 for unknown section ids", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "associate", clearanceLevel: "public" })
    const related = viaApi<{ items: Array<{ judgmentId: string }>; sectionCitationLinkage: string }>("getRelatedJudgments")
    const body = await related(apiCall(token, { firmId, sectionId, limit: "10" }))
    expect(body.sectionCitationLinkage).toBe("available")
    expect(body.items.some((i) => i.judgmentId === judgmentId)).toBe(true)

    const partial = await related(apiCall(token, { firmId, sectionId: orphanSectionId, limit: "10" }))
    expect(partial.sectionCitationLinkage).toBe("partial")
    expect(partial.items).toHaveLength(0)

    const unknown = randomUUID()
    await expect(related(apiCall(token, { firmId, sectionId: unknown, limit: "10" }))).rejects.toBeInstanceOf(ApiError)
    await expect(related(apiCall(token, { firmId, sectionId: unknown, limit: "10" }))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    })
  })

  it("bookmarkAuthority stores higher(authority, internal) classification on the bookmark", async () => {
    const firmId = uniq("firm")
    const { token, uid } = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
    const bookmark = viaApi<{ bookmarkId: string }>("bookmarkAuthority")
    const { bookmarkId } = await bookmark(
      apiCall(token, {
        firmId,
        authorityKind: "statute_section",
        authorityId: sectionId,
        note: "PG HTTP fixture pin",
      })
    )
    const snap = await adminDb().collection("library_bookmarks").doc(bookmarkId).get()
    expect(snap.exists).toBe(true)
    const data = snap.data()!
    expect(data.userId).toBe(uid)
    expect(data.firmId).toBe(firmId)
    expect(data.classification).toBe(higherClassification("public", "internal"))

    const cite = await bookmark(
      apiCall(token, {
        firmId,
        authorityKind: "citation",
        authorityId: judgmentId,
      })
    )
    const citeSnap = await adminDb().collection("library_bookmarks").doc(cite.bookmarkId).get()
    expect(citeSnap.data()?.classification).toBe(higherClassification("public", "internal"))
  })

  it("intern cannot call browseLibrary (403)", async () => {
    const firmId = uniq("firm")
    const { token } = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
    const browse = viaApi("browseLibrary")
    await expect(browse(apiCall(token, { firmId }))).rejects.toMatchObject({ status: 403 })
  })
})