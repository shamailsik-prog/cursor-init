import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { type CorpusDb, type PublishSummary } from "./corpusPg"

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

export type LawLibraryPgSeed = {
  sectionId: string
  judgmentId: string
  /** Published section with no judgments citing it (partial linkage probe). */
  orphanSectionId: string
}

function writeBatch(doc: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "law-lib-pg-"))
  const file = path.join(dir, "batch.json")
  fs.writeFileSync(file, JSON.stringify(doc))
  return file
}

function expectPublished(summary: PublishSummary, itemKey: string, entityType?: string) {
  const row = summary.items.find((i) => i.item_key === itemKey && (entityType ? i.entity_type === entityType : true))
  if (!row || (row.decision !== "promoted" && row.decision !== "unchanged")) {
    throw new Error(`publish: expected promoted/unchanged ${itemKey}, got ${JSON.stringify(row ?? null)}`)
  }
}

/** Seeds synthetic 2099 statutes + judgment and patches statutes_cited for Module 34 PG tests. */
export async function seedLawLibraryPgCorpus(db: CorpusDb): Promise<LawLibraryPgSeed> {
  await db.admin.query(`REVOKE corpus_authority_reader FROM "${db.readerUser}"`)
  await db.admin.query(`GRANT corpus_reader TO "${db.readerUser}"`)

  const history302 = {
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
    section: { section_number: "302", chapter: "XVI", current_title: "Synthetic module 34 section" },
    history: "current_text_only",
    versions: [
      {
        version_no: 1,
        effective_from: "2099-01-01",
        effective_to: null,
        title: null,
        text: "Synthetic 2099 fixture text only.",
        version_confidence: null,
      },
    ],
  }
  const history399 = {
    kind: "statute_section_history",
    item_key: "ll-s399",
    trust: trusted,
    provenance: PROVENANCE,
    statute: {
      name: "Test Act 2099",
      short_name: "TA 2099",
      year_enacted: 2099,
      jurisdiction: "Federal",
      status: null,
    },
    section: {
      section_number: "399",
      chapter: "XVI",
      current_title: "Synthetic orphan section (no citations)",
    },
    history: "current_text_only",
    versions: [
      {
        version_no: 1,
        effective_from: "2099-01-01",
        effective_to: null,
        title: null,
        text: "Orphan fixture section.",
        version_confidence: null,
      },
    ],
  }
  const judgment = {
    kind: "judgment",
    item_key: "ll-j-cites",
    trust: trusted,
    provenance: PROVENANCE,
    citations: [
      {
        parts: {
          reporter: "PLD",
          year: "2099",
          page: "7001",
          court: "SC",
          series: null,
          note: null,
        },
      },
    ],
    case_title: "Synthetic Law Library 2099",
    bench_type: "DB",
    decision_date: "2099-06-01",
    full_text: "Synthetic judgment citing a statute section id in post-publish patch only.",
  }
  const summary = (await db.publish(
    writeBatch({
      format: "corpus-publication-batch/1",
      batch_key: "curated/law-library-2099",
      source_kind: "curated",
      items: [history302, history399, judgment],
    })
  )) as PublishSummary

  expectPublished(summary, "ll-s302", "statute_section")
  expectPublished(summary, "ll-s399", "statute_section")
  expectPublished(summary, "ll-j-cites", "judgment")

  const jRow = summary.items.find((i) => i.item_key === "ll-j-cites" && i.entity_id)
  const judgmentId = jRow?.entity_id ?? ""
  if (!judgmentId) throw new Error("publish: missing judgment id")

  const sec = await db.admin.query<{ id: string; num: string }>(
    `SELECT ss.id::text AS id, ss.section_number AS num FROM public.v_statute_section ss
      JOIN public.v_statute st ON st.id = ss.statute_id
     WHERE st.name = 'Test Act 2099' AND ss.section_number IN ('302', '399')`
  )
  const sectionId = sec.rows.find((r) => r.num === "302")?.id ?? ""
  const orphanSectionId = sec.rows.find((r) => r.num === "399")?.id ?? ""
  if (!sectionId || !orphanSectionId) throw new Error("publish: missing section ids on views")

  await db.admin.query(`UPDATE public.judgment SET statutes_cited = $1::jsonb WHERE id = $2::uuid`, [
    JSON.stringify([{ section_id: sectionId }]),
    judgmentId,
  ])

  return { sectionId, judgmentId, orphanSectionId }
}