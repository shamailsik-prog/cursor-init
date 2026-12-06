import { createHash } from "node:crypto"
import type { Firestore } from "firebase-admin/firestore"
import { attestFilingChecklistForRelease } from "@/platform/d4/filingChecklistGate"
import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"

const AT = "2026-11-24T00:00:00.000Z"

/**
 * Replaces a Next compose row with the Functions release `create_package` re-reads.
 * The route does not trust the in-memory stamp.
 */
export async function writeCanonicalFunctionsDraft(
  db: Firestore,
  draft: {
    id: string
    firmId: string
    matterId: string
    templateId: string
    title: string
    body: string
    createdBy: string
  }
): Promise<void> {
  const hash = createHash("sha256").update(draft.body, "utf8").digest("hex")
  const produced = completeFilingProduced(draft.templateId, "partner_a")
  const filingChecklist = attestFilingChecklistForRelease(draft.templateId, produced, "partner_a", AT)
  const versionId = `${draft.id}_1`
  await db.collection("drafts").doc(draft.id).set({
    firmId: draft.firmId,
    matterId: draft.matterId,
    documentTypeId: draft.templateId,
    title: draft.title,
    classification: "internal",
    status: "approved",
    locked: true,
    currentVersion: 1,
    approvedVersion: 1,
    approvedBy: "partner_a",
    approvalAuthorId: draft.createdBy,
    approvedBodySha256: hash,
    currentBodySha256: hash,
    createdBy: draft.createdBy,
    filingChecklist,
    gateResult: { status: "OK", overridden: false },
  })
  await db.collection("draft_versions").doc(versionId).set({
    firmId: draft.firmId,
    draftId: draft.id,
    title: draft.title,
    body: draft.body,
    bodySha256: hash,
    createdBy: draft.createdBy,
  })
  await db.collection("draft_gate_results").doc(versionId).set({
    firmId: draft.firmId,
    version: 1,
    bodySha256: hash,
    status: "OK",
    resultId: `gate-${draft.id}`,
    temporal: [],
  })
}
