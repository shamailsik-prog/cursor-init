/**
 * L5.4 filing-checklist gate for release (spec line 3890, audit A-6).
 *
 * `approveDraft` calls `requireFilingChecklistForRelease` before it approves, and again on the
 * draft re-read inside the approval transaction, immediately before the write that sets
 * `status: "approved"`. Any later export or finalise that requires that approval must call
 * this same function and must not release when it throws. The check fails closed: a known
 * filing profile with a mandatory item still open is refused, and so is an empty or unknown
 * type, because neither proves the filing is complete. A verified type with no filing
 * accompaniment (`no_filing_profile`: a notice, a memo, a will, an opinion) has no mandatory
 * item to miss, so release is not a filing of that checklist.
 *
 * The pure checklist does not read `SIKANDER_FLAG_D4_CHECKLIST`. This gate does not either.
 * Approval always runs it.
 */
import { HttpError, type FilingChecklistErrorDetails } from "../http/errors"
import { blockIfIncomplete, type Produced } from "./checklist"

export const FILING_CHECKLIST_INCOMPLETE = "filing_checklist_incomplete"

/** What an approval stores so a later export can see the gate ran. `ready` is true only after this function returns. */
export type FilingReleaseRecord = {
  documentTypeId: string
  ready: true
  /** Null when every mandatory item is closed. `no_filing_profile` when the type names no filing accompaniment. */
  reason: "no_filing_profile" | null
  missingMandatory: []
}

/**
 * Refusal the API returns as 422 `filing_checklist_incomplete`, with `reason` and
 * `missingMandatory` on the error body so a client can show which items are still open.
 */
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

/**
 * Guard for approval and for every export or finalise that requires it.
 * Returns the record the approval stores. Throws `FilingChecklistIncompleteError` when the
 * filing is not proven complete.
 */
export function requireFilingChecklistForRelease(documentTypeId: unknown, produced?: Produced | null): FilingReleaseRecord {
  const id = typeof documentTypeId === "string" ? documentTypeId : ""
  const block = blockIfIncomplete(id, produced)
  if (!block.blocked) {
    return { documentTypeId: id, ready: true, reason: null, missingMandatory: [] }
  }
  if (block.reason === "no_filing_profile") {
    return { documentTypeId: id, ready: true, reason: "no_filing_profile", missingMandatory: [] }
  }
  throw new FilingChecklistIncompleteError(block.reason ?? FILING_CHECKLIST_INCOMPLETE, block.missingMandatory)
}
