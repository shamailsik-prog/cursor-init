/**
 * Module 22 Statutes Viewer (D5-2). GETs read the corpus through the library adapter. Pins are
 * firm/matter rows in Firestore. Nothing here scrapes, and missing versions are returned as missing.
 */
import { FieldValue } from "firebase-admin/firestore"
import { isKnownClassification } from "../p5/classification"
import { decodeCursor, parsePage } from "../d1/pagination"
import { adminDb } from "../admin"
import { HttpError } from "../http/errors"
import type { Caller } from "../p5/auth"
import { checkPermission } from "../p5/permission"
import { isSafeDocId, type Data, type FirmOperation } from "../p5/common"
import { diffSectionRecord, isIsoDate, viewSection } from "./asAt"
import { getStatuteLibrary, StatuteLibraryUnavailableError } from "./statuteLibrary"
import { buildStatuteTree } from "./statuteTree"
import { STATUTE_PINS, type SearchHit, type SectionView, type StatuteNode, type StatuteSummary } from "./types"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_FILTER = 200
const ANNEX_A_JURISDICTIONS = ["Federal", "Sindh", "Punjab", "KP", "Balochistan", "ICT", "GB", "AJK"] as const

const badQuery = () => new HttpError(400, "invalid_query")

function parseOptionalString(value: unknown, max = MAX_FILTER): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.length > max) throw badQuery()
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function parseUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw badQuery()
  return value
}

function parseAsAt(value: unknown): string | null {
  if (value === undefined || value === "") return null
  if (!isIsoDate(value)) throw badQuery()
  return value
}

/** Decimal integers only. `1e0` and `0x2` are 400, not version 1 / 2. */
function parseVersionNo(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d{0,8}$/.test(value)) throw badQuery()
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) throw badQuery()
  return n
}

function parseJurisdiction(value: unknown): string | undefined {
  const raw = parseOptionalString(value, 32)
  if (raw === undefined) return undefined
  if (!(ANNEX_A_JURISDICTIONS as readonly string[]).includes(raw)) throw badQuery()
  return raw
}

async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
  const decision = await checkPermission(caller, "research", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw new HttpError(403, decision.reason.replaceAll("-", "_"))
}

async function withLibrary<T>(fn: (lib: ReturnType<typeof getStatuteLibrary>) => Promise<T>): Promise<T> {
  try {
    return await fn(getStatuteLibrary())
  } catch (err) {
    if (err instanceof StatuteLibraryUnavailableError) throw new HttpError(503, "corpus_unavailable")
    throw err
  }
}

function metaVersions(view: SectionView) {
  return view.versions
}

/**
 * searchStatutes(?act=&section=&q=&jurisdiction=&limit=&cursor=)
 */
export const searchStatutesOp: FirmOperation<{ items: Array<StatuteSummary | SearchHit>; nextCursor: string | null }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalString(data.matterId, 128)
    if (matterId !== undefined && !isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const act = parseOptionalString(data.act)
    const section = parseOptionalString(data.section)
    const q = parseOptionalString(data.q)
    const jurisdiction = parseJurisdiction(data.jurisdiction)
    const { limit, cursor } = parsePage(data)
    const after = cursor === null ? undefined : decodeCursor(cursor)
    const result = await (async () => {
      if (section || (q && (act || section))) {
        const items = await withLibrary((lib) => lib.search({ act, section, q, jurisdiction, limit }))
        return { items, nextCursor: null }
      }
      if (act && !q && !section) {
        return withLibrary((lib) => lib.listStatutes({ jurisdiction, q: act, limit, after: after ? { name: after.sortKey, id: after.id } : undefined }))
      }
      if (q && !act && !section) {
        return withLibrary(async (lib) => {
          const listed = await lib.listStatutes({
            jurisdiction,
            q,
            limit,
            after: after ? { name: after.sortKey, id: after.id } : undefined,
          })
          const found = await lib.search({ q, jurisdiction, limit })
          return { items: [...listed.items, ...found], nextCursor: listed.nextCursor }
        })
      }
      return withLibrary((lib) =>
        lib.listStatutes({
          jurisdiction,
          q,
          limit,
          after: after ? { name: after.sortKey, id: after.id } : undefined,
        })
      )
    })()
    await audit.allow()
    return result
  },
}

/**
 * getStatute(?statuteId=)
 */
export const getStatuteOp: FirmOperation<{ statute: StatuteSummary; tree: StatuteNode[] }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalString(data.matterId, 128)
    if (matterId !== undefined && !isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const statuteId = parseUuid(data.statuteId)
    audit.target = `statutes/${statuteId}`
    const found = await withLibrary((lib) => lib.getStatute(statuteId))
    if (!found) throw new HttpError(404, "not_found")
    await audit.allow()
    return {
      statute: found.statute,
      tree: buildStatuteTree(
        {
          id: found.statute.id,
          name: found.statute.name,
          shortName: found.statute.shortName,
          yearEnacted: found.statute.yearEnacted,
        },
        found.sections.map((s) => ({
          id: s.sectionId,
          statuteId: found.statute.id,
          sectionNumber: s.sectionNumber,
          chapter: s.chapter,
          currentTitle: s.currentTitle,
        }))
      ),
    }
  },
}

/**
 * getSection(?sectionId=&asAt=) — covering version, or `{ status: "missing" }` with no text.
 */
export const getSectionOp: FirmOperation<SectionView> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async ({ caller, now }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalString(data.matterId, 128)
    if (matterId !== undefined && !isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const sectionId = parseUuid(data.sectionId)
    const asAt = parseAsAt(data.asAt)
    audit.target = `statute_sections/${sectionId}`
    const record = await withLibrary((lib) => lib.getSection(sectionId))
    if (!record) throw new HttpError(404, "not_found")
    await audit.allow()
    return viewSection(record, asAt, now)
  },
}

/**
 * getAmendments(?sectionId=) — version trail with amending instruments. Text is included because
 * it is corpus text; the viewer still must not display a version the corpus does not have.
 */
export const getAmendmentsOp: FirmOperation<{ sectionId: string; versions: SectionView["versions"] }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalString(data.matterId, 128)
    if (matterId !== undefined && !isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const sectionId = parseUuid(data.sectionId)
    audit.target = `statute_sections/${sectionId}`
    const record = await withLibrary((lib) => lib.getSection(sectionId))
    if (!record) throw new HttpError(404, "not_found")
    await audit.allow()
    const view = viewSection(record, null)
    return { sectionId, versions: metaVersions(view) }
  },
}

/**
 * diffSectionVersions(?sectionId=&fromVersion=&toVersion=).
 * Absent version → 404 version_missing. Unusable confidence → HTTP 200
 * `{ status: "missing", reason: "unusable_confidence" }` with no text (same as getSection).
 */
export const diffSectionVersionsOp: FirmOperation<ReturnType<typeof diffSectionRecord>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalString(data.matterId, 128)
    if (matterId !== undefined && !isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const sectionId = parseUuid(data.sectionId)
    const fromVersion = parseVersionNo(data.fromVersion)
    const toVersion = parseVersionNo(data.toVersion)
    audit.target = `statute_sections/${sectionId}`
    const record = await withLibrary((lib) => lib.getSection(sectionId))
    if (!record) throw new HttpError(404, "not_found")
    const diff = diffSectionRecord(record, fromVersion, toVersion)
    if (diff.status === "missing" && diff.reason === "version_missing") throw new HttpError(404, "version_missing")
    await audit.allow()
    return diff
  },
}

/**
 * pinStatuteSection { matterId, sectionId, asAt? } — records a pin; does not copy statute text.
 */
export const pinStatuteSectionOp: FirmOperation<{ pinId: string; sectionId: string; matterId: string }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statute_pins",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = data.matterId
    if (!isSafeDocId(matterId)) throw badQuery()
    await requireResearch(caller, matterId)
    const sectionId = parseUuid(data.sectionId)
    const asAt = parseAsAt(data.asAt)
    audit.target = `matters/${matterId}`
    const matterSnap = await adminDb().collection("matters").doc(matterId).get()
    const matter = matterSnap.data()
    if (!matter || matter.firmId !== caller.firmId) throw new HttpError(404, "not_found")
    const record = await withLibrary((lib) => lib.getSection(sectionId))
    if (!record) throw new HttpError(404, "not_found")
    const pinId = `${matterId}_${sectionId}`
    await adminDb().runTransaction(async (tx) => {
      const liveSnap = await tx.get(adminDb().collection("matters").doc(matterId))
      const live = liveSnap.data()
      if (!live || live.firmId !== caller.firmId) throw new HttpError(404, "not_found")
      const classification = isKnownClassification(live.classification) ? live.classification : "confidential"
      tx.set(adminDb().collection(STATUTE_PINS).doc(pinId), {
        firmId: caller.firmId,
        matterId,
        sectionId,
        statuteId: record.statute.id,
        sectionNumber: record.sectionNumber,
        instrument: record.statute.shortName ?? record.statute.name,
        shortName: record.statute.shortName,
        asAt,
        createdBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        classification,
      })
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { pinId, sectionId, matterId }
  },
}
