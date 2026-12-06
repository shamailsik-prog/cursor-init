/**
 * Dual control for draft approval (R2-02, F320-M-01).
 * The partner who approves must be someone other than the author and other
 * than every editor in the approved version's lineage. A save walks the
 * previous version. A restore walks the restored version and its editors,
 * and does not treat an abandoned later version as part of that lineage.
 * Filing re-checks the same ids from the stored versions.
 */

export const INDEPENDENT_APPROVER_REQUIRED = "independent_approver_required"

/** approveDraft refuses while an in-force override is not named by this id. */
export const OVERRIDE_ACKNOWLEDGEMENT_REQUIRED = "override_acknowledgement_required"

export type ApprovalActors = {
  /** User id of the draft's author (createdBy). */
  authorUid: string
  /** User id recorded on the approval (approvalAuthorId). Filing compares both. */
  recordedAuthorUid?: string
  /** User id of the version being approved (that version's createdBy). */
  editorUid?: string
  /** Author and editors in the approved version's lineage, including restored sources. */
  contributorUids?: readonly string[]
}

export type LineageVersion = {
  version: number
  createdBy: string
  kind?: string
  restoredFrom?: number
}

/**
 * True only when `approverUid` is a non-empty id distinct from every known
 * author, recorded author, last editor and lineage contributor. An empty
 * author and an empty recorded author together are not independent. An empty
 * editor is not independent when `editorRequired` is set (the approval call);
 * filing leaves the last-editor id optional so a version row without one does
 * not by itself refuse a release that already names a different approver and
 * author. A lineage contributor still refuses the approver when one is named.
 */
export function approverIsIndependent(
  approverUid: string,
  actors: ApprovalActors,
  opts?: { editorRequired?: boolean }
): boolean {
  const approver = approverUid.trim()
  if (!approver) return false
  const author = actors.authorUid.trim()
  const recorded = (actors.recordedAuthorUid ?? "").trim()
  if (!author && !recorded) return false
  if (author && approver === author) return false
  if (recorded && approver === recorded) return false
  const editor = (actors.editorUid ?? "").trim()
  if (opts?.editorRequired && !editor) return false
  if (editor && approver === editor) return false
  for (const raw of actors.contributorUids ?? []) {
    const contributor = raw.trim()
    if (contributor && approver === contributor) return false
  }
  return true
}

/**
 * Sorted contributor ids for `approvedVersion`, or null when the lineage
 * cannot be proved: a missing version, a restore with no source, a cycle,
 * or a visited version that names no editor. The draft author is included
 * when the id is non-empty. A restore follows `restoredFrom` and does not
 * walk the version number it replaced. Any other version walks the previous
 * number, and also `restoredFrom` when that field is set.
 */
export function lineageContributors(
  authorUid: string,
  versions: readonly LineageVersion[],
  approvedVersion: number
): string[] | null {
  if (!Number.isSafeInteger(approvedVersion) || approvedVersion < 1) return null
  const byVersion = new Map<number, LineageVersion>()
  for (const row of versions) {
    if (!Number.isSafeInteger(row.version) || row.version < 1) return null
    byVersion.set(row.version, row)
  }
  const ids = new Set<string>()
  const author = authorUid.trim()
  if (author) ids.add(author)
  const seen = new Set<number>()
  const walk = (n: number): boolean => {
    if (seen.has(n)) return true
    if (!Number.isSafeInteger(n) || n < 1) return false
    seen.add(n)
    const row = byVersion.get(n)
    if (!row) return false
    const editor = row.createdBy.trim()
    if (!editor) return false
    ids.add(editor)
    const restored = row.restoredFrom
    if (row.kind === "restore") {
      if (typeof restored !== "number" || !Number.isSafeInteger(restored) || restored < 1 || restored === n) return false
      return walk(restored)
    }
    if (typeof restored === "number" && Number.isSafeInteger(restored) && restored >= 1 && restored !== n) {
      if (!walk(restored)) return false
    }
    if (n > 1) return walk(n - 1)
    return true
  }
  if (!walk(approvedVersion)) return null
  if (ids.size === 0) return null
  return [...ids].sort()
}
