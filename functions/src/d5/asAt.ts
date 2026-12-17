/**
 * Point-in-time selection for Module 22 / L17.1. Uses the shared in-force rule. A missing or
 * unusable covering version is returned as `missing` with no text — never the current text in its
 * place, and never a fabricated provision.
 */
import {
  coveringVersion,
  MIN_VERSION_CONFIDENCE,
  SectionHistoryInconsistentError,
  versionUsable,
  type SectionVersionRow,
} from "@/services/d4-2/sectionInForce"
import { diffStatuteText, type StatuteDiffOp } from "./statuteDiff"
import type { InstrumentSummary, SectionRecord, SectionVersion, SectionVersionMeta, SectionView } from "./types"

export { MIN_VERSION_CONFIDENCE, versionUsable }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Calendar date `YYYY-MM-DD` in UTC. `2099-13-45` is not a date. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

export function utcToday(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

function metaOf(v: SectionVersion): SectionVersionMeta {
  const { text: _text, ...rest } = v
  return rest
}

function asRow(v: SectionVersion): SectionVersionRow {
  return {
    versionNo: v.versionNo,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo,
    text: v.text,
    versionConfidence: v.versionConfidence,
  }
}

function findVersion(record: SectionRecord, row: SectionVersionRow): SectionVersion | undefined {
  return record.versions.find(
    (v) => v.versionNo === row.versionNo && v.effectiveFrom === row.effectiveFrom && v.text === row.text
  )
}

export function viewSection(record: SectionRecord, asAt: string | null, nowMs?: number): SectionView {
  const versions = [...record.versions].sort((a, b) => a.versionNo - b.versionNo || a.effectiveFrom.localeCompare(b.effectiveFrom))
  const metas = versions.map(metaOf)
  const base = {
    sectionId: record.sectionId,
    sectionNumber: record.sectionNumber,
    chapter: record.chapter,
    currentTitle: record.currentTitle,
    statute: record.statute,
    versions: metas,
  }
  if (versions.length === 0) {
    return { status: "missing", reason: "no_history", asAt, ...base }
  }

  const date = asAt ?? utcToday(nowMs)
  let covering: SectionVersionRow | null
  try {
    covering = coveringVersion(versions.map(asRow), date)
  } catch (err) {
    if (err instanceof SectionHistoryInconsistentError) {
      return { status: "missing", reason: "inconsistent_history", asAt: date, ...base }
    }
    throw err
  }
  if (!covering) {
    return { status: "missing", reason: "no_version_for_date", asAt: date, ...base }
  }
  if (!versionUsable(covering.versionConfidence)) {
    return { status: "missing", reason: "unusable_confidence", asAt: date, ...base }
  }
  const version = findVersion(record, covering)
  if (!version) {
    return { status: "missing", reason: "no_version_for_date", asAt: date, ...base }
  }
  const current = version.effectiveTo === null
  return { status: "ok", current, asAt: asAt, ...base, version }
}

export type SectionDiffView =
  | {
      status: "ok"
      sectionId: string
      fromVersionNo: number
      toVersionNo: number
      fromInstrument: InstrumentSummary | null
      toInstrument: InstrumentSummary | null
      ops: StatuteDiffOp[]
    }
  | {
      status: "missing"
      reason: "version_missing" | "unusable_confidence"
      sectionId: string
      fromVersionNo: number
      toVersionNo: number
    }

/**
 * Diff two numbered versions of one section. A version `getSection` / `viewSection` would treat as
 * missing (absent, or unusable confidence) is returned as missing with no text and no ops.
 *
 * HTTP mapping (diffSectionVersions): an absent version is 404 `version_missing`. A version that
 * exists but is unusable (`unusable_confidence`) is HTTP 200 `{ status: "missing" }` with no text,
 * the same shape as getSection.
 */
export function diffSectionRecord(record: SectionRecord, fromVersionNo: number, toVersionNo: number): SectionDiffView {
  const from = record.versions.find((v) => v.versionNo === fromVersionNo)
  const to = record.versions.find((v) => v.versionNo === toVersionNo)
  const missing = (reason: "version_missing" | "unusable_confidence"): SectionDiffView => ({
    status: "missing",
    reason,
    sectionId: record.sectionId,
    fromVersionNo,
    toVersionNo,
  })
  if (!from || !to) return missing("version_missing")
  if (!versionUsable(from.versionConfidence) || !versionUsable(to.versionConfidence)) {
    return missing("unusable_confidence")
  }
  return {
    status: "ok",
    sectionId: record.sectionId,
    fromVersionNo: from.versionNo,
    toVersionNo: to.versionNo,
    fromInstrument: from.amendingInstrument,
    toInstrument: to.amendingInstrument,
    ops: diffStatuteText(from.text, to.text),
  }
}
