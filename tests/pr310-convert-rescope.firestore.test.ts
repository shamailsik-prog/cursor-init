/**
 * PR310-L-001: convertToMatter rewrites copied matterIds in the same transaction,
 * and the emulator-only backfill heals rows converted before that write existed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Timestamp } from "../functions/node_modules/firebase-admin/lib/firestore/index.js"
import { adminDb } from "../functions/src/admin"
import { convertToMatter } from "../functions/src/d1/looseVault/convert"
import { tagLooseFile } from "../functions/src/d1/looseVault/tags"
import { HttpError } from "../functions/src/http/errors"
import { backfillStaleDocumentMatterCopies } from "../functions/src/d1/looseVault/rescopeDocumentMatter"

const HAS_FIRESTORE = Boolean(process.env.FIRESTORE_EMULATOR_HOST)
const F = "firmRescope"
const actor = {
  uid: "partnerRescope",
  firmId: F,
  role: "partner" as const,
  clearanceLevel: "privileged-restricted" as const,
}

function looseRow() {
  return {
    firmId: F,
    matterId: null,
    contentHash: "cd".repeat(32),
    sourceChannel: "bulk",
    classification: "confidential",
    storagePath: `fs://${F}/loose/partnerRescope`,
    isImmutable: true,
    byteSize: 12,
    mimeType: "application/pdf",
    objectVersion: 1,
    uploadedBy: actor.uid,
    objectBytesStatus: "available",
    createdAt: Timestamp.fromMillis(0),
  }
}

describe.skipIf(!HAS_FIRESTORE)("convertToMatter re-scopes copied rows", () => {
  const docId = "pr310-rescope-doc"
  const matterId = "pr310-rescope-matter"
  const staleId = "pr310-rescope-stale"

  beforeAll(async () => {
    process.env.SIKANDER_FLAG_L4_LOOSE_VAULT = "true"
    const db = adminDb()
    await db.collection("matters").doc(matterId).set({
      firmId: F,
      clientId: "c1",
      title: "rescope",
      classification: "confidential",
      status: "live",
    })
    await db.collection("matter_members").doc(`${matterId}_${actor.uid}`).set({
      firmId: F,
      matterId,
      userId: actor.uid,
      addedBy: actor.uid,
      classification: "confidential",
    })
    await db.collection("documents").doc(docId).set(looseRow())
    const copy = { firmId: F, matterId: null, documentId: docId, classification: "confidential" }
    await db.collection("document_workflow").doc(docId).set({ ...copy, status: "processing", reviewerId: null, version: 1, updatedAt: 1 })
    await db.collection("workflow_events").doc("pr310-rescope-event").set({ ...copy, id: "pr310-rescope-event", action: "status_transition" })
    await db.collection("jobs").doc("pr310-rescope-job").set({ ...copy, jobType: "ocr" })
    await db.collection("document_versions").doc("pr310-rescope-ver").set({ ...copy, version: 1 })
    await db.collection("ocr_texts").doc("pr310-rescope-ocr").set(copy)
    await db.collection("evidence_items").doc("pr310-rescope-ev").set(copy)
    await db.collection("custody_events").doc("pr310-rescope-cus").set(copy)
    await db.collection("workflow_ops_activity").doc("pr310-rescope-act").set(copy)
    await db.collection("audit_log").doc("pr310-rescope-aud").set({ ...copy, target: `documents/${docId}`, action: "loose_vault.convert" })
    await db.collection("committee_outputs").doc("pr310-rescope-out").set({
      firmId: F,
      matterId: null,
      classification: "confidential",
      documentIds: [docId],
    })
  })

  afterAll(async () => {
    const db = adminDb()
    const ids = [
      ["documents", docId],
      ["documents", staleId],
      ["matters", matterId],
      ["matter_members", `${matterId}_${actor.uid}`],
      ["document_workflow", docId],
      ["document_workflow", staleId],
      ["workflow_events", "pr310-rescope-event"],
      ["jobs", "pr310-rescope-job"],
      ["document_versions", "pr310-rescope-ver"],
      ["ocr_texts", "pr310-rescope-ocr"],
      ["evidence_items", "pr310-rescope-ev"],
      ["custody_events", "pr310-rescope-cus"],
      ["workflow_ops_activity", "pr310-rescope-act"],
      ["audit_log", "pr310-rescope-aud"],
      ["committee_outputs", "pr310-rescope-out"],
    ] as const
    await Promise.all(ids.map(([collection, id]) => db.collection(collection).doc(id).delete().catch(() => undefined)))
  })

  it("writes the matter id onto every copy and leaves a second pass unchanged", async () => {
    const converted = await convertToMatter(actor, docId, matterId)
    expect(converted.alreadyConverted).toBe(false)
    const db = adminDb()
    for (const [collection, id] of [
      ["document_workflow", docId],
      ["workflow_events", "pr310-rescope-event"],
      ["jobs", "pr310-rescope-job"],
      ["document_versions", "pr310-rescope-ver"],
      ["ocr_texts", "pr310-rescope-ocr"],
      ["evidence_items", "pr310-rescope-ev"],
      ["custody_events", "pr310-rescope-cus"],
      ["workflow_ops_activity", "pr310-rescope-act"],
      ["audit_log", "pr310-rescope-aud"],
      ["committee_outputs", "pr310-rescope-out"],
    ] as const) {
      expect((await db.collection(collection).doc(id).get()).get("matterId"), collection).toBe(matterId)
    }
    const again = await convertToMatter(actor, docId, matterId)
    expect(again.alreadyConverted).toBe(true)
    expect((await db.collection("document_workflow").doc(docId).get()).get("matterId")).toBe(matterId)
    try {
      await tagLooseFile(actor, docId, { clientName: "Khan" })
      expect.fail("tagLooseFile should refuse a converted document")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(409)
      expect((err as HttpError).code).toBe("not_loose")
    }
  })

  it("backfills a stale null left by an earlier convert, then changes nothing", async () => {
    const db = adminDb()
    await db.collection("documents").doc(staleId).set({ ...looseRow(), matterId })
    await db.collection("document_workflow").doc(staleId).set({
      firmId: F,
      matterId: null,
      documentId: staleId,
      status: "queued",
      reviewerId: null,
      version: 0,
      updatedAt: 1,
      classification: "confidential",
    })
    const first = await backfillStaleDocumentMatterCopies(db)
    expect(first.updated).toBeGreaterThanOrEqual(1)
    expect((await db.collection("document_workflow").doc(staleId).get()).get("matterId")).toBe(matterId)
    const second = await backfillStaleDocumentMatterCopies(db)
    expect(second.updated).toBe(0)
  })
})
