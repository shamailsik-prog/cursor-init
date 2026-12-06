/**
 * Test fixture only. Stamps the proof `createFilingPackage` requires onto a draft the Next
 * compose spine just wrote, so unit tests can keep exercising package mechanics.
 *
 * This is not a second way to file. Production compose never sets `filingRelease`; the filing
 * loader builds it only from the Cloud Functions gate documents.
 */
import { createHash } from "node:crypto"
import { rememberFilingRelease } from "@/platform/d4/canonicalFilingRelease"
import { attestFilingChecklistForRelease } from "@/platform/d4/filingChecklistGate"
import type { SpineStore } from "@/platform/spine/store"
import { requireSupportedDraftBody, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"
import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"

const AT = "2026-11-24T00:00:00.000Z"

export function markDraftReadyForFiling(store: SpineStore, draftId: string): void {
  const draft = store.drafts.get(draftId)
  if (!draft) throw new Error(`draft ${draftId} is not in the store`)
  const body = requireSupportedDraftBody(draft.body)
  const title = requireSupportedDraftTitle(draft.title)
  const hash = createHash("sha256").update(body, "utf8").digest("hex")
  const produced = completeFilingProduced(draft.templateId, "partner_a") ?? {}
  const filingChecklist = attestFilingChecklistForRelease(draft.templateId, produced, "partner_a", AT)
  store.drafts.set(draftId, { ...draft, body, title, locked: true })
  rememberFilingRelease(draftId, {
    status: "approved",
    locked: true,
    currentVersion: 1,
    approvedVersion: 1,
    approvedBy: "partner_a",
    authorId: draft.createdBy,
    recordedAuthorId: draft.createdBy,
    editorId: draft.createdBy,
    contributorIds: [draft.createdBy],
    approvedBodySha256: hash,
    currentBodySha256: hash,
    title,
    documentTypeId: draft.templateId,
    gate: {
      version: 1,
      bodySha256: hash,
      status: "OK",
      resultId: `memory-${draftId}`,
      overridden: false,
      temporalAllOk: true,
    },
    override: null,
    filingChecklist,
  })
}
