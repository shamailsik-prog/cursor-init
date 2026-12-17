/**
 * Module 34 law-library corpus adapter on the F05 Postgres harness: corpus_reader login only,
 * synthetic 2099 publication fixtures, no migrations.
 */
import { randomUUID } from "node:crypto"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { PgLawLibraryCorpus } from "@/platform/corpus/pgLawLibraryCorpus"
import { readCorpusReaderConfig } from "../src/d4/corpusReaderConfig"
import { resetLawLibrarySourceForTests } from "@/services/d5-2/lawLibraryCorpus"
import { type CorpusDb, createCorpusDb } from "./corpusPg"
import { seedLawLibraryPgCorpus } from "./d5.law-library.pg-fixture"

let db: CorpusDb
const pools: PgLawLibraryCorpus[] = []
let sectionId = ""
let judgmentId = ""
let orphanSectionId = ""

function readerConfig() {
  process.env.SIKANDER_LAW_LIBRARY_CORPUS = "postgres"
  process.env.SIKANDER_CORPUS_READER_URL = db.readerUrl
  process.env.SIKANDER_CORPUS_MAX_STALENESS_HOURS = "24"
  delete process.env.SIKANDER_CORPUS_READER_CA
  const r = readCorpusReaderConfig(
    {
      SIKANDER_CORPUS_READER_URL: db.readerUrl,
      SIKANDER_CORPUS_MAX_STALENESS_HOURS: "24",
    },
    false
  )
  if (!r.ok) throw new Error(`reader config: ${r.reason}`)
  return r.config
}

function corpus(): PgLawLibraryCorpus {
  const c = new PgLawLibraryCorpus(readerConfig())
  pools.push(c)
  return c
}

beforeAll(async () => {
  db = await createCorpusDb("lawlib")
  const seed = await seedLawLibraryPgCorpus(db)
  sectionId = seed.sectionId
  judgmentId = seed.judgmentId
  orphanSectionId = seed.orphanSectionId
}, 180_000)

afterAll(async () => {
  for (const p of pools) await p.end().catch(() => undefined)
  await resetLawLibrarySourceForTests().catch(() => undefined)
  await db.drop()
})

describe("PgLawLibraryCorpus (Module 34, F05 harness)", () => {
  it("corpus_reader login cannot read classification_rank (production grants)", async () => {
    const client = new pg.Client({ connectionString: db.readerUrl })
    await client.connect()
    try {
      await expect(client.query("SELECT 1 FROM public.classification_rank LIMIT 1")).rejects.toBeTruthy()
    } finally {
      await client.end()
    }
  })

  it("browse returns the published section for corpus_reader", async () => {
    const body = await corpus().browse({ limit: 10 }, "public")
    expect(body.items.some((i) => i.sectionId === sectionId)).toBe(true)
  })

  it("browse q search with LIKE metacharacters returns 200 and sane counts", async () => {
    const c = corpus()
    for (const q of ["synthetic", "100%", "a_b", "trail\\"]) {
      const body = await c.browse({ limit: 50, q }, "public")
      expect(Array.isArray(body.items)).toBe(true)
    }
    const hit = await c.browse({ limit: 50, q: "Synthetic module 34" }, "public")
    expect(hit.items.some((i) => i.sectionId === sectionId)).toBe(true)
    const miss = await c.browse({ limit: 50, q: "zzzz-no-match-zzzz" }, "public")
    expect(miss.items).toHaveLength(0)
  })

  it("relatedJudgments finds judgments citing the section when clearance allows", async () => {
    const body = await corpus().relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(body.sectionCitationLinkage).toBe("available")
    expect(body.items.some((i) => i.judgmentId === judgmentId)).toBe(true)
    expect(body.items[0]!.citationHref).toBe(`/library/citations/${judgmentId}`)
  })

  it("reports partial linkage when corpus links exist but not for this section", async () => {
    const body = await corpus().relatedJudgments({ sectionId: orphanSectionId, limit: 10 }, "public")
    expect(body.sectionCitationLinkage).toBe("partial")
    expect(body.items).toHaveLength(0)
  })

  it("reports unavailable linkage when statutes_cited has no section ids", async () => {
    await db.admin.query(`UPDATE public.judgment SET statutes_cited = '[]'::jsonb WHERE id = $1::uuid`, [judgmentId])
    const body = await corpus().relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(body.sectionCitationLinkage).toBe("unavailable")
    expect(body.items).toHaveLength(0)
    await db.admin.query(`UPDATE public.judgment SET statutes_cited = $1::jsonb WHERE id = $2::uuid`, [
      JSON.stringify([{ section_id: sectionId }]),
      judgmentId,
    ])
  })

  it("public caller gets unavailable not partial when every corpus linker is above clearance", async () => {
    await db.admin.query(`UPDATE public.judgment SET classification = 'privileged-restricted' WHERE id = $1::uuid`, [judgmentId])
    const low = await corpus().relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(low.sectionCitationLinkage).toBe("unavailable")
    expect(low.items).toHaveLength(0)
    const orphan = await corpus().relatedJudgments({ sectionId: orphanSectionId, limit: 10 }, "public")
    expect(orphan.sectionCitationLinkage).toBe("unavailable")
    expect(low.items.some((i) => i.judgmentId === judgmentId)).toBe(false)
    expect(low.nextCursor).toBeNull()
    const high = await corpus().relatedJudgments({ sectionId, limit: 10 }, "privileged-restricted")
    expect(high.items.some((i) => i.judgmentId === judgmentId)).toBe(true)
    await db.admin.query(`SELECT declassify($1::uuid, 'public', $2, $3)`, [
      judgmentId,
      "f05-law-library-fixture",
      "Synthetic F05 fixture classification reset.",
    ])
  })

  it("resolveBookmarkAuthority refuses judgments the caller cannot clear (M29)", async () => {
    await db.admin.query(`UPDATE public.judgment SET classification = 'confidential' WHERE id = $1::uuid`, [judgmentId])
    const c = corpus()
    await expect(
      c.resolveBookmarkAuthority(
        { authorityKind: "citation", authorityId: judgmentId, classification: "public" },
        "public"
      )
    ).rejects.toMatchObject({ code: "not_found" })
    const ok = await c.resolveBookmarkAuthority(
      { authorityKind: "citation", authorityId: judgmentId, classification: "public" },
      "confidential"
    )
    expect(ok.classification).toBe("confidential")
    await db.admin.query(`SELECT declassify($1::uuid, 'public', $2, $3)`, [
      judgmentId,
      "f05-law-library-fixture",
      "Synthetic F05 fixture classification reset.",
    ])
  })

  it("unknown classification labels do not appear as public", async () => {
    const ghost = randomUUID()
    await db.admin.query(
      `INSERT INTO public.judgment (id, case_title, bench_type, decision_date, full_text, confidence, review_status, classification, statutes_cited)
       VALUES ($1::uuid, 'Ghost', 'division', '2099-07-01', 'x', 0.95, 'promoted', 'not-a-real-label', $2::jsonb)`,
      [ghost, JSON.stringify([{ section_id: sectionId }])]
    )
    const body = await corpus().relatedJudgments({ sectionId, limit: 50 }, "privileged-restricted")
    expect(body.items.some((i) => i.judgmentId === ghost)).toBe(false)
    await db.admin.query(`DELETE FROM public.judgment WHERE id = $1::uuid`, [ghost])
  })
})