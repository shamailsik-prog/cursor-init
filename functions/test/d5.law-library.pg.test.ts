/**
 * Module 34 law-library corpus adapter on the F05 Postgres harness: corpus_reader login only,
 * synthetic 2099 publication fixtures, no migrations.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { PgLawLibraryCorpus } from "@/platform/corpus/pgLawLibraryCorpus"
import { readCorpusReaderConfig } from "../src/d4/corpusReaderConfig"
import { resetLawLibrarySourceForTests } from "@/services/d5-2/lawLibraryCorpus"
import { CORPUS_FIXTURES, type CorpusDb, type PublishSummary, createCorpusDb } from "./corpusPg"

const PROVENANCE = {
  source_name: "f05-law-library-fixture",
  source_url: "https://f05.example.invalid/law-library",
  raw_storage_key: null,
  fetched_at: "2099-03-01T00:00:00Z",
  content_hash: "cc".repeat(32),
  extraction_method: "manual",
  extractor_version: "law-library-pg-1",
}
const trusted = { level: "trusted", confidence: 0.95 }

let db: CorpusDb
const pools: PgLawLibraryCorpus[] = []
let sectionId = ""
let judgmentId = ""

function writeBatch(doc: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "law-lib-pg-"))
  const file = path.join(dir, "batch.json")
  fs.writeFileSync(file, JSON.stringify(doc))
  return file
}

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
  await db.admin.query(`REVOKE corpus_authority_reader FROM "${db.readerUser}"`)
  await db.admin.query(`GRANT corpus_reader TO "${db.readerUser}"`)

  const history = {
    kind: "statute_section_history",
    item_key: "ll-s302",
    trust: trusted,
    provenance: PROVENANCE,
    statute: {
      name: "Test Act 2099",
      short_name: "TA 2099",
      year_enacted: 2099,
      jurisdiction: "Federal",
      status: null,
    },
    section: { section_number: "302", chapter: "XVI", current_title: "Synthetic section 302" },
    history: "initial",
    versions: [{ version_no: 1, effective_from: "2099-01-01", effective_to: null, title: null, text: "Synthetic 2099 text.", version_confidence: 0.95 }],
  }
  const judgment = {
    kind: "judgment",
    item_key: "ll-j-cites",
    trust: trusted,
    provenance: PROVENANCE,
    citations: [{ text: "2099 PLD SC 7001" }],
    case_title: "Synthetic Law Library 2099",
    bench_type: "single",
    decision_date: "2099-06-01",
    full_text: "Synthetic judgment citing section 302 only.",
  }
  const summary = (await db.publish(
    writeBatch({
      format: "corpus-publication-batch/1",
      batch_key: "curated/law-library-2099",
      source_kind: "curated",
      items: [history, judgment],
    })
  )) as PublishSummary

  const jRow = summary.items.find((i) => i.item_key === "ll-j-cites" && i.entity_id)
  if (!jRow?.entity_id) throw new Error("publish: missing judgment id")
  judgmentId = jRow.entity_id

  const sec = await db.admin.query<{ id: string }>(
    `SELECT ss.id::text AS id FROM public.v_statute_section ss
      JOIN public.v_statute st ON st.id = ss.statute_id
     WHERE st.name = 'Test Act 2099' AND ss.section_number = '302' LIMIT 1`
  )
  sectionId = sec.rows[0]?.id ?? ""
  if (!sectionId) throw new Error("publish: missing section id on views")

  await db.admin.query(`UPDATE public.judgment SET statutes_cited = $1::jsonb WHERE id = $2::uuid`, [
    JSON.stringify([{ section_id: sectionId }]),
    judgmentId,
  ])
}, 180_000)

afterAll(async () => {
  for (const p of pools) await p.end().catch(() => undefined)
  await resetLawLibrarySourceForTests().catch(() => undefined)
  await db.drop()
})

describe("PgLawLibraryCorpus (Module 34, F05 harness)", () => {
  it("browse returns the published section for corpus_reader", async () => {
    const body = await corpus().browse({ limit: 10 }, "public")
    expect(body.items.some((i) => i.sectionId === sectionId)).toBe(true)
  })

  it("relatedJudgments finds judgments citing the section when clearance allows", async () => {
    const body = await corpus().relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(body.items.some((i) => i.judgmentId === judgmentId)).toBe(true)
    expect(body.items[0]!.citationHref).toBe(`/library/citations/${judgmentId}`)
  })

  it("relatedJudgments omits judgments above the caller clearance", async () => {
    await db.admin.query(`UPDATE public.judgment SET classification = 'privileged-restricted' WHERE id = $1::uuid`, [judgmentId])
    const low = await corpus().relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(low.items.some((i) => i.judgmentId === judgmentId)).toBe(false)
    const high = await corpus().relatedJudgments({ sectionId, limit: 10 }, "privileged-restricted")
    expect(high.items.some((i) => i.judgmentId === judgmentId)).toBe(true)
    await db.admin.query(`UPDATE public.judgment SET classification = 'public' WHERE id = $1::uuid`, [judgmentId])
  })
})