/**
 * L5.4 filing-checklist gate for release (spec line 3890, audit A-6).
 *
 * `approveDraft` and the legacy filings `decide_package` approval call
 * `requireFilingChecklistForRelease` before release, and again on the draft re-read inside the
 * decision transaction, immediately before the write. Any later export or finalise that requires
 * that approval must call this same function and must not release when it throws. The check fails
 * closed: a known
 * filing profile with a mandatory item still open is refused, and so is an empty or unknown
 * type, because neither proves the filing is complete. A verified type with no filing
 * accompaniment (`no_filing_profile`: a notice, a memo, a will, an opinion) has no mandatory
 * item to miss, so release is not a filing of that checklist.
 *
 * The pure checklist does not read `SIKANDER_FLAG_D4_CHECKLIST`. This gate does not either.
 * Approval always runs it.
 */
import { blockIfIncomplete, getReadiness, type ManualTick, type Produced } from "./checklist"

export const FILING_CHECKLIST_INCOMPLETE = "filing_checklist_incomplete"

/** One item the release closed, attributed to the authenticated caller at a server timestamp. */
export type FilingChecklistTick = {
  itemId: string
  by: string
  at: string
  notApplicable?: boolean
}

/**
 * What an approval stores so a later export can see the gate ran. `ready` is true only after this
 * function returns. `ticks` are the mandatory items that closed the gate, each with the server
 * caller and the server timestamp. A client-supplied `by` or `at` is never copied here.
 */
export type FilingReleaseRecord = {
  documentTypeId: string
  ready: true
  /** Null when every mandatory item is closed. `no_filing_profile` when the type names no filing accompaniment. */
  reason: "no_filing_profile" | null
  missingMandatory: []
  ticks: FilingChecklistTick[]
}

/**
 * Refusal the API returns as 422 `filing_checklist_incomplete`, with `reason` and
 * `missingMandatory` on the error body so a client can show which items are still open.
 */
/** 422 `filing_checklist_incomplete`. The route copies `reason` and `missingMandatory` and nothing else. */
export class FilingChecklistIncompleteError extends Error {
  readonly status = 422
  readonly code = FILING_CHECKLIST_INCOMPLETE
  readonly reason: string
  readonly missingMandatory: readonly string[]

  constructor(reason: string, missingMandatory: readonly string[]) {
    super(reason)
    this.name = "FilingChecklistIncompleteError"
    this.reason = reason
    this.missingMandatory = [...missingMandatory]
  }

  toErrorBody(): { code: string; reason: string; missingMandatory: string[] } {
    return { code: this.code, reason: this.reason, missingMandatory: [...this.missingMandatory] }
  }
}

/** 400 `invalid_filing_produced`. The body is the code alone. */
export class InvalidFilingProducedError extends Error {
  readonly status = 400
  readonly code = "invalid_filing_produced"

  constructor() {
    super("invalid_filing_produced")
    this.name = "InvalidFilingProducedError"
  }

  toErrorBody(): { code: string } {
    return { code: this.code }
  }
}

/**
 * Guard for approval and for every export or finalise that requires it.
 * Returns the record the approval stores. Throws `FilingChecklistIncompleteError` when the
 * filing is not proven complete.
 */
export function requireFilingChecklistForRelease(documentTypeId: unknown, produced?: Produced | null): FilingReleaseRecord {
  const id = typeof documentTypeId === "string" ? documentTypeId : ""
  const block = blockIfIncomplete(id, produced)
  if (!block.blocked) {
    return { documentTypeId: id, ready: true, reason: null, missingMandatory: [], ticks: [] }
  }
  if (block.reason === "no_filing_profile") {
    return { documentTypeId: id, ready: true, reason: "no_filing_profile", missingMandatory: [], ticks: [] }
  }
  throw new FilingChecklistIncompleteError(block.reason ?? FILING_CHECKLIST_INCOMPLETE, block.missingMandatory)
}

/**
 * Replaces every client `by` and `at` with the authenticated caller and a server timestamp.
 * The item ids and `notApplicable` flags are the client's statement of what was produced.
 */
export function stampFilingProduced(produced: Produced | null | undefined, by: string, at: string): Produced {
  const src = produced ?? {}
  const manual = Array.isArray(src.manualTicks) ? src.manualTicks : []
  const out: Produced = {
    manualTicks: manual.map((tick) => ({
      itemId: tick.itemId,
      by,
      at,
      ...(tick.notApplicable === true ? { notApplicable: true } : {}),
    })),
  }
  if ("affidavitId" in src) out.affidavitId = src.affidavitId
  if ("docketId" in src) out.docketId = src.docketId
  if ("annexureIds" in src) out.annexureIds = src.annexureIds
  return out
}

function gatedTicks(documentTypeId: string, produced: Produced, by: string, at: string): FilingChecklistTick[] {
  const readiness = getReadiness(documentTypeId, produced)
  if (!readiness.known) return []
  return readiness.items
    .filter((item) => item.mandatory && item.done)
    .map((item) => ({
      itemId: item.id,
      by,
      at,
      ...(item.completedBy === "not_applicable" ? { notApplicable: true } : {}),
    }))
}

/**
 * The release call. Stamps the caller and the server time, then `requireFilingChecklistForRelease`.
 * The returned ticks are the mandatory items that closed that call, so a stored decision can be
 * checked against the gate that allowed it. A client `by` is not readable from the result.
 */
export function attestFilingChecklistForRelease(
  documentTypeId: unknown,
  produced: Produced | null | undefined,
  by: string,
  at: string,
): FilingReleaseRecord {
  const stamped = stampFilingProduced(produced, by, at)
  const release = requireFilingChecklistForRelease(documentTypeId, stamped)
  if (release.reason === "no_filing_profile") return release
  const id = typeof documentTypeId === "string" ? documentTypeId : ""
  return { ...release, ticks: gatedTicks(id, stamped, by, at) }
}

const MAX_FILING_PRODUCED = 100
const MAX_FILING_ID_CHARS = 200
const FILING_PRODUCED_KEYS = new Set(["affidavitId", "docketId", "annexureIds", "manualTicks"])
const TICK_KEYS = new Set(["itemId", "by", "at", "notApplicable"])

function plainObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return null
  return value as Record<string, unknown>
}

function filingId(value: unknown, invalid: () => InvalidFilingProducedError): string {
  if (typeof value !== "string" || [...value].length < 1 || [...value].length > MAX_FILING_ID_CHARS) throw invalid()
  return value
}

/**
 * What the filing already contains, as the approval sends it. Absent is nothing produced
 * (the checklist then fails closed for a type that has one). Null, an array, a non-plain object,
 * an unknown field, or a field of the wrong shape is 400 `invalid_filing_produced`. A tick's
 * `by` and `at` may be omitted. When they are sent they are still shape-checked, and the release
 * ignores them: the stored tick uses the authenticated caller and a server timestamp.
 */
export function parseFilingProduced(value: unknown): Produced {
  if (value === undefined) return {}
  const invalid = () => new InvalidFilingProducedError()
  const raw = plainObject(value)
  if (raw === null) throw invalid()
  for (const key of Object.keys(raw)) {
    if (!FILING_PRODUCED_KEYS.has(key)) throw invalid()
  }
  const out: Produced = {}
  if ("affidavitId" in raw) {
    if (raw.affidavitId !== null) out.affidavitId = filingId(raw.affidavitId, invalid)
    else out.affidavitId = null
  }
  if ("docketId" in raw) {
    if (raw.docketId !== null) out.docketId = filingId(raw.docketId, invalid)
    else out.docketId = null
  }
  if ("annexureIds" in raw) {
    if (!Array.isArray(raw.annexureIds) || raw.annexureIds.length > MAX_FILING_PRODUCED) throw invalid()
    out.annexureIds = raw.annexureIds.map((entry) => filingId(entry, invalid))
  }
  if ("manualTicks" in raw) {
    if (!Array.isArray(raw.manualTicks) || raw.manualTicks.length > MAX_FILING_PRODUCED) throw invalid()
    out.manualTicks = raw.manualTicks.map((entry) => {
      const tick = plainObject(entry)
      if (tick === null) throw invalid()
      for (const key of Object.keys(tick)) {
        if (!TICK_KEYS.has(key)) throw invalid()
      }
      if (!("itemId" in tick)) throw invalid()
      const parsed: ManualTick = {
        itemId: filingId(tick.itemId, invalid),
        by: "by" in tick ? filingId(tick.by, invalid) : "",
        at: "at" in tick ? filingId(tick.at, invalid) : "",
      }
      if ("notApplicable" in tick) {
        if (typeof tick.notApplicable !== "boolean") throw invalid()
        parsed.notApplicable = tick.notApplicable
      }
      return parsed
    })
  }
  return out
}
