/**
 * Module 22 PgStatuteLibrary against real Postgres. Synthetic statute only. Runs only with
 * F05_AUTHORITY_SUITE=1 (functions/vitest.config.ts); a missing SIKANDER_POSTGRES_URL then fails
 * the run instead of skipping it.
 */
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import pg from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { PgStatuteLibrary } from "../src/d5/pgStatuteLibrary"
import { StatuteLibraryUnavailableError } from "../src/d5/unavailable"
import { readCorpusReaderConfig, type CorpusReaderConfig } from "../src/d4/corpusReaderConfig"
import { type CorpusDb, createCorpusDb } from "./corpusPg"

const ACT = "D5 Synthetic Library Act 2099"
const V1 = "D5 synthetic s.7 as enacted (test text)"
const V2 = "D5 synthetic s.7 as amended (test text)"
const PROVENANCE = {
  source_name: "d5-library-fixture",
  source_url: "https://d5.example.invalid/library",
  raw_storage_key: null,
  fetched_at: "2099-01-02T03:04:05Z",
  content_hash: "d5".repeat(32),
  extraction_method: "manual",
  extractor_version: "d5-library-1",
}
const trusted = { level: "trusted", confidence: 0.95 }

let db: CorpusDb
const libraries: PgStatuteLibrary[] = []
const batchDirs: string[] = []
const extraRoles: string[] = []
let libraryConfig: CorpusReaderConfig
let sectionId = ""
let statuteId = ""

function writeBatch(doc: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d5-library-"))
  batchDirs.push(dir)
  const file = path.join(dir, "batch.json")
  fs.writeFileSync(file, JSON.stringify(doc))
  return file
}

function history(versions: unknown[]) {
  return {
    kind: "statute_section_history",
    item_key: "d5-s7",
    trust: trusted,
    provenance: PROVENANCE,
    statute: {
      name: ACT,
      short_name: "D5 Lib 2099",
      year_enacted: 2099,
      jurisdiction: "Federal",
      status: null,
    },
    section: { section_number: "7", chapter: "Part I, Chapter I", current_title: "D5 synthetic section 7" },
    history: "amendment_history",
    versions,
  }
}

function version(no: number, from: string, to: string | null, text: string) {
  return { version_no: no, effective_from: from, effective_to: to, title: null, text, version_confidence: 0.9 }
}

async function libraryLogin(): Promise<CorpusReaderConfig> {
  const name = `d5r_${randomUUID().slice(0, 8)}`
  const password = randomUUID()
  await db.admin.query(`CREATE ROLE "${name}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`)
  extraRoles.push(name)
  await db.admin.query(`GRANT corpus_reader TO "${name}"`)
  await db.admin.query(`GRANT CONNECT ON DATABASE "${db.name}" TO "${name}"`)
  const url = new URL(db.readerUrl)
  url.username = name
  url.password = password
  const parsed = readCorpusReaderConfig(
    { SIKANDER_CORPUS_READER_URL: url.toString(), SIKANDER_CORPUS_MAX_STALENESS_HOURS: "24" },
    false
  )
  if (!parsed.ok) throw new Error(`library reader config: ${parsed.reason}`)
  return parsed.config
}

beforeAll(async () => {
  db = await createCorpusDb("d5lib")
  await db.publish(
    writeBatch({
      format: "corpus-publication-batch/1",
      batch_key: "curated/d5-library-2099",
      source_kind: "curated",
      items: [
        history([
          version(1, "2099-01-01", "2099-07-01", V1),
          version(2, "2099-07-01", null, V2),
        ]),
      ],
    })
  )
  const ids = await db.admin.query(
    "SELECT s.id::text AS statute_id, ss.id::text AS section_id FROM statute_section ss JOIN statute s ON s.id = ss.statute_id WHERE s.name = $1 AND ss.section_number = '7'",
    [ACT]
  )
  statuteId = ids.rows[0]?.statute_id as string
  sectionId = ids.rows[0]?.section_id as string
  expect(statuteId).toMatch(/^[0-9a-f-]{36}$/i)
  expect(sectionId).toMatch(/^[0-9a-f-]{36}$/i)
  libraryConfig = await libraryLogin()
}, 240_000)

afterEach(async () => {
  await Promise.all(libraries.splice(0).map((lib) => lib.end()))
})

afterAll(async () => {
  await db?.drop()
  if (extraRoles.length) {
    const server = new pg.Client({ connectionString: process.env.SIKANDER_POSTGRES_URL })
    await server.connect()
    try {
      for (const role of extraRoles.reverse()) await server.query(`DROP ROLE IF EXISTS "${role}"`)
    } finally {
      await server.end()
    }
  }
  for (const dir of batchDirs) fs.rmSync(dir, { recursive: true, force: true })
}, 120_000)

function library(): PgStatuteLibrary {
  const lib = new PgStatuteLibrary(libraryConfig)
  libraries.push(lib)
  return lib
}

describe("PgStatuteLibrary (Module 22)", () => {
  it("lists and loads the synthetic act and its section text from the corpus views", async () => {
    const lib = library()
    const listed = await lib.listStatutes({ q: "D5 Synthetic Library", limit: 10 })
    expect(listed.items.some((row) => row.id === statuteId && row.name === ACT && row.jurisdiction === "Federal")).toBe(true)
    const found = await lib.getStatute(statuteId)
    expect(found?.statute.name).toBe(ACT)
    expect(found?.sections.map((s) => s.sectionNumber)).toEqual(["7"])
    const section = await lib.getSection(sectionId)
    expect(section?.sectionNumber).toBe("7")
    expect(section?.versions.map((v) => v.text)).toEqual([V1, V2])
    expect(section?.versions.every((v) => v.text !== "")).toBe(true)
  })

  it("searches by act and by section, and honours jurisdiction", async () => {
    const lib = library()
    const byAct = await lib.search({ act: "D5 Synthetic Library", limit: 10 })
    expect(byAct.some((hit) => hit.statute.id === statuteId && hit.match === "act")).toBe(true)
    const bySection = await lib.search({ section: "7", limit: 10 })
    expect(bySection.some((hit) => hit.sectionId === sectionId && hit.sectionNumber === "7")).toBe(true)
    const punjab = await lib.search({ section: "7", jurisdiction: "Punjab", limit: 10 })
    expect(punjab).toEqual([])
    const federal = await lib.search({ section: "7", jurisdiction: "Federal", limit: 10 })
    expect(federal.some((hit) => hit.sectionId === sectionId)).toBe(true)
  })

  it("returns null for a non-UUID id instead of querying", async () => {
    const lib = library()
    expect(await lib.getStatute("not-a-uuid")).toBeNull()
    expect(await lib.getSection("not-a-uuid")).toBeNull()
  })

  it("refuses an extra SELECT grant on the library role (M20)", async () => {
    const role = libraryConfig.user
    await db.admin.query(`GRANT SELECT ON public.judgment TO "${role}"`)
    try {
      const lib = library()
      const err = await lib.listStatutes({ limit: 10 }).then(
        () => {
          throw new Error("expected wrong_role")
        },
        (e: unknown) => e
      )
      expect(err).toBeInstanceOf(StatuteLibraryUnavailableError)
      expect(err).toMatchObject({ reason: "wrong_role" })
    } finally {
      await db.admin.query(`REVOKE SELECT ON public.judgment FROM "${role}"`)
    }
  })

  it("honours jurisdiction on act search (N2d) and on text search (N2e)", async () => {
    const punjabId = randomUUID()
    const punjabSectionId = randomUUID()
    const punjabText = `D5-PUNJAB-ONLY-TOKEN-${punjabId.slice(0, 8)}`
    await db.admin.query(
      `INSERT INTO statute (id, name, short_name, year_enacted, jurisdiction, status, review_status)
       VALUES ($1, $2, 'D5 Lib Punjab 2099', 2099, 'Punjab', 'in_force', 'promoted')`,
      [punjabId, ACT]
    )
    await db.admin.query(
      `INSERT INTO statute_section (id, statute_id, section_number, chapter, current_title, review_status)
       VALUES ($1, $2, '7', 'Part I, Chapter I', 'D5 Punjab synthetic section 7', 'promoted')`,
      [punjabSectionId, punjabId]
    )
    await db.admin.query(
      `INSERT INTO statute_section_version (id, section_id, version_no, effective_from, effective_to, text, version_confidence, review_status)
       VALUES (gen_random_uuid(), $1, 1, '2099-01-01', NULL, $2, 0.9, 'promoted')`,
      [punjabSectionId, punjabText]
    )
    try {
      const lib = library()
      const punjabAct = await lib.search({ act: "D5 Synthetic Library", jurisdiction: "Punjab", limit: 10 })
      expect(punjabAct.every((hit) => hit.statute.jurisdiction === "Punjab")).toBe(true)
      expect(punjabAct.some((hit) => hit.statute.id === punjabId && hit.match === "act")).toBe(true)
      expect(punjabAct.some((hit) => hit.statute.id === statuteId)).toBe(false)

      const federalAct = await lib.search({ act: "D5 Synthetic Library", jurisdiction: "Federal", limit: 10 })
      expect(federalAct.every((hit) => hit.statute.jurisdiction === "Federal")).toBe(true)
      expect(federalAct.some((hit) => hit.statute.id === statuteId && hit.match === "act")).toBe(true)
      expect(federalAct.some((hit) => hit.statute.id === punjabId)).toBe(false)

      const punjabTextHits = await lib.search({ q: punjabText, jurisdiction: "Punjab", limit: 10 })
      expect(punjabTextHits.some((hit) => hit.sectionId === punjabSectionId && hit.match === "text")).toBe(true)
      const leakedToFederal = await lib.search({ q: punjabText, jurisdiction: "Federal", limit: 10 })
      expect(leakedToFederal.some((hit) => hit.sectionId === punjabSectionId)).toBe(false)
      const leakedToPunjab = await lib.search({ q: V2, jurisdiction: "Punjab", limit: 10 })
      expect(leakedToPunjab.some((hit) => hit.sectionId === sectionId)).toBe(false)
    } finally {
      await db.admin.query(`DELETE FROM statute_section_version WHERE section_id = $1`, [punjabSectionId])
      await db.admin.query(`DELETE FROM statute_section WHERE id = $1`, [punjabSectionId])
      await db.admin.query(`DELETE FROM statute WHERE id = $1`, [punjabId])
    }
  })

  it("excludes low-confidence version text from text search (L3)", async () => {
    const hidden = `D5-LOWCONF-TOKEN-${randomUUID().slice(0, 8)}`
    const versionId = randomUUID()
    await db.admin.query(
      `INSERT INTO statute_section_version (id, section_id, version_no, effective_from, effective_to, text, version_confidence, review_status)
       VALUES ($1, $2, 3, '2098-01-01', '2098-06-01', $3, 0.5, 'promoted')`,
      [versionId, sectionId, hidden]
    )
    try {
      const lib = library()
      const hits = await lib.search({ q: hidden, limit: 10 })
      expect(hits.some((hit) => hit.sectionId === sectionId)).toBe(false)
      expect(hits.every((hit) => hit.match !== "text" || !JSON.stringify(hit).includes(hidden))).toBe(true)
      const usable = await lib.search({ q: V2, jurisdiction: "Federal", limit: 10 })
      expect(usable.some((hit) => hit.sectionId === sectionId && hit.match === "text")).toBe(true)
    } finally {
      await db.admin.query(`DELETE FROM statute_section_version WHERE id = $1`, [versionId])
    }
  })

  it("does not list a quarantined statute (promoted-only views)", async () => {
    const heldId = randomUUID()
    const heldName = `D5 Quarantined Held Act ${heldId.slice(0, 8)}`
    await db.admin.query(
      `INSERT INTO statute (id, name, jurisdiction, review_status) VALUES ($1, $2, 'Federal', 'quarantined')`,
      [heldId, heldName]
    )
    const lib = library()
    const listed = await lib.listStatutes({ q: "D5 Quarantined Held", limit: 20 })
    expect(listed.items.some((row) => row.id === heldId || row.name === heldName)).toBe(false)
    expect(await lib.getStatute(heldId)).toBeNull()
    const search = await lib.search({ act: heldName, limit: 10 })
    expect(search.some((hit) => hit.statute.id === heldId)).toBe(false)
  })
})
