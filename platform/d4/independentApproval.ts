/**
 * Dual control for draft approval (R2-02).
 * The partner who approves a draft must be someone other than the author and
 * other than the last editor of the locked content. Filing re-checks the same
 * comparison against the ids stored on the draft.
 */

export const INDEPENDENT_APPROVER_REQUIRED = "independent_approver_required"

export type ApprovalActors = {
  /** User id of the draft's author (createdBy). */
  authorUid: string
  /** User id recorded on the approval (approvalAuthorId). Filing compares both. */
  recordedAuthorUid?: string
  /** User id of the version being approved (version createdBy). */
  editorUid?: string
}

/**
 * True only when `approverUid` is a non-empty id distinct from every known
 * author or editor. An empty author is not independent. An empty editor is
 * not independent when `editorRequired` is set (the approval call); filing
 * leaves it optional so a version row without an editor id does not by itself
 * refuse a release that already records a different approver and author.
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
  return true
}
