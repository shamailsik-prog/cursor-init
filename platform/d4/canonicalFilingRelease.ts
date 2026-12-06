/**
 * The proof a filing package requires, kept off `platform/spine/store.ts` (F41 spine budget).
 * The filing loader and the test fixture are the only writers. A request body is not one.
 */
import type { FilingReleaseRecord } from "@/platform/d4/filingChecklistGate"

export type CanonicalFilingGate = {
  version: number
  bodySha256: string
  status: string
  resultId: string
  /** The draft summary says this run's override cleared the non-OK findings. */
  overridden: boolean
  temporalAllOk: boolean
}

export type CanonicalFilingOverride = {
  version: number
  bodySha256: string
  resultId: string
  /** Id the approval must name. Falls back to the override document id when a stored row has none. */
  overrideId: string
  /** Partner who recorded the override. Empty when the row names none. */
  by: string
  /** A later edit marked this override dead. */
  invalidated: boolean
}

export type CanonicalFilingRelease = {
  status: "approved" | "draft"
  locked: boolean
  currentVersion: number
  approvedVersion: number | null
  approvedBy: string
  /** Draft author (createdBy). Empty when the stored row names none. */
  authorId?: string
  /** Author id recorded on the approval. Falls back to authorId when absent. */
  recordedAuthorId?: string
  /** Last editor of the approved version. Absent when the version row names none. */
  editorId?: string
  /** Editors and the author recomputed from the version lineage at filing. */
  contributorIds?: string[]
  /** Contributor ids stored on the approval. Unioned with the recomputed lineage. */
  recordedContributorIds?: string[]
  /** Override id the approval named. Empty when the approval named none. */
  acknowledgedOverrideId?: string
  /** The version lineage could not be proved from the stored rows. */
  lineageUnproven?: boolean
  /** Body hash frozen at approval. Checked only when it is a non-empty string. */
  approvedBodySha256?: string
  currentBodySha256: string
  /** Title the gate read, before the filing route normalises it. */
  title: string
  documentTypeId: string
  gate: CanonicalFilingGate | null
  override: CanonicalFilingOverride | null
  filingChecklist: FilingReleaseRecord | null
  /** Set only when this release was read from Firestore on this request. */
  origin?: "functions"
}

const releases = new Map<string, CanonicalFilingRelease>()

export function rememberFilingRelease(draftId: string, release: CanonicalFilingRelease): void {
  releases.set(draftId, release)
}

export function filingReleaseFor(draftId: string): CanonicalFilingRelease | undefined {
  return releases.get(draftId)
}

export function forgetFilingRelease(draftId: string): void {
  releases.delete(draftId)
}

/** Test isolation. `resetRuntimeStoreForTests` calls this so a release cannot outlive its draft. */
export function clearFilingReleasesForTests(): void {
  releases.clear()
}
