/**
 * Functions adapter for the shared filing-checklist gate (`platform/d4/filingChecklistGate`).
 * The evaluation stays in that module. This file only turns its refusals into `HttpError`
 * so the Functions router can answer 422 and 400.
 */
import {
  FilingChecklistIncompleteError as SharedIncomplete,
  InvalidFilingProducedError,
  attestFilingChecklistForRelease as attestShared,
  parseFilingProduced as parseShared,
  requireFilingChecklistForRelease as requireShared,
  FILING_CHECKLIST_INCOMPLETE,
  stampFilingProduced,
  type FilingChecklistTick,
  type FilingReleaseRecord,
} from "@/platform/d4/filingChecklistGate"
import { HttpError, type FilingChecklistErrorDetails } from "../http/errors"

export { FILING_CHECKLIST_INCOMPLETE, stampFilingProduced, type FilingChecklistTick, type FilingReleaseRecord }

export class FilingChecklistIncompleteError extends HttpError {
  readonly reason: string
  readonly missingMandatory: readonly string[]

  constructor(reason: string, missingMandatory: readonly string[]) {
    const details: FilingChecklistErrorDetails = { reason, missingMandatory: [...missingMandatory] }
    super(422, FILING_CHECKLIST_INCOMPLETE, reason, details)
    this.name = "FilingChecklistIncompleteError"
    this.reason = reason
    this.missingMandatory = details.missingMandatory
  }
}

function lift<T>(run: () => T): T {
  try {
    return run()
  } catch (err) {
    if (err instanceof SharedIncomplete) throw new FilingChecklistIncompleteError(err.reason, [...err.missingMandatory])
    if (err instanceof InvalidFilingProducedError) throw new HttpError(err.status, err.code)
    throw err
  }
}

export function requireFilingChecklistForRelease(
  documentTypeId: unknown,
  produced?: Parameters<typeof requireShared>[1],
): FilingReleaseRecord {
  return lift(() => requireShared(documentTypeId, produced))
}

export function attestFilingChecklistForRelease(
  documentTypeId: unknown,
  produced: Parameters<typeof attestShared>[1],
  by: string,
  at: string,
): FilingReleaseRecord {
  return lift(() => attestShared(documentTypeId, produced, by, at))
}

export function parseFilingProduced(value: unknown): ReturnType<typeof parseShared> {
  return lift(() => parseShared(value))
}
