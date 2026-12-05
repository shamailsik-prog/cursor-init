import { describe, expect, it } from "vitest"
import { backfillStaleDocumentMatterCopies } from "../functions/src/d1/looseVault/rescopeDocumentMatter"
import { createMemoryRepositories } from "@/platform/persistence/spineRepositories"
import {
  planAssignReviewer,
  planReviewDecision,
  planWorkflowTransition,
  viewStoredDocument,
  type AssignReviewerPlanInput,
  type DocumentWorkflowTransitionInput,
  type ReviewDecisionPlanInput,
} from "@/platform/persistence/documentWorkflowTransition"
import { newStore, type DocumentRecord } from "@/platform/spine/store"

const doc: DocumentRecord = {
  id: "doc-1",
  firmId: "firmA",
  matterId: "matter-1",
  contentHash: "abc",
  sourceChannel: "web",
  classification: "internal",
  storagePath: "memory://doc-1",
  isImmutable: false,
  byteSize: 12,
  mimeType: "application/pdf",
  objectVersion: 1,
  uploadedBy: "partner_a",
  objectBytesStatus: "missing",
}

function input(overrides: Partial<DocumentWorkflowTransitionInput> = {}): DocumentWorkflowTransitionInput {
  return {
    firmId: "firmA",
    actorId: "partner_a",
    documentId: doc.id,
    nextStatus: "processing",
    reason: "unit",
    expectedStatus: "queued",
    expectedVersion: 0,
    observedClassification: "internal",
    observedMatterId: "matter-1",
    eventId: "wfe_unit",
    auditId: "aud_unit",
    now: 1_700_000_000_000,
    ...overrides,
  }
}

describe("planWorkflowTransition", () => {
  it("creates generation 1 from an absent workflow row", () => {
    const plan = planWorkflowTransition(
      { kind: "row", row: doc },
      { kind: "absent" },
      input()
    )
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.row).toMatchObject({ status: "processing", version: 1, reviewerId: null })
    expect(plan.event.action).toBe("status_transition")
    expect(plan.audit.action).toBe("document_workflow_transition")
    expect(plan.activity.documentId).toBe(doc.id)
  })

  it("returns 404 for an unknown document and 409 when the observed generation moved", () => {
    const missing = planWorkflowTransition({ kind: "absent" }, { kind: "absent" }, input())
    expect(missing).toMatchObject({ ok: false, status: 404, code: "unknown_document" })

    const raced = planWorkflowTransition(
      { kind: "row", row: doc },
      {
        kind: "row",
        row: {
          documentId: doc.id,
          firmId: "firmA",
          matterId: doc.matterId,
          status: "processing",
          reviewerId: null,
          updatedAt: 1,
          version: 1,
        },
      },
      input()
    )
    expect(raced).toMatchObject({ ok: false, status: 409, code: "workflow_conflict" })
  })

  it("returns 400 for an illegal transition once the generation matches", () => {
    const plan = planWorkflowTransition(
      { kind: "row", row: doc },
      {
        kind: "row",
        row: {
          documentId: doc.id,
          firmId: "firmA",
          matterId: doc.matterId,
          status: "processing",
          reviewerId: "associate_a",
          updatedAt: 1,
          version: 1,
        },
      },
      input({ expectedStatus: "processing", expectedVersion: 1, nextStatus: "queued" })
    )
    expect(plan).toMatchObject({
      ok: false,
      status: 400,
      code: "invalid_transition",
      message: "invalid transition: processing -> queued",
    })
  })
})

describe("memory workflow.transitionIfCurrent", () => {
  it("lets exactly one of two same-generation transitions commit", async () => {
    const store = newStore()
    store.documents.set(doc.id, doc)
    const repos = createMemoryRepositories(store)
    const [first, second] = await Promise.all([
      repos.workflow.transitionIfCurrent(input({ eventId: "wfe_a", auditId: "aud_a" })),
      repos.workflow.transitionIfCurrent(input({ eventId: "wfe_b", auditId: "aud_b" })),
    ])
    const wins = [first, second].filter((result) => result.ok)
    expect(wins).toHaveLength(1)
    const loser = [first, second].find((result) => !result.ok)
    expect(loser).toMatchObject({ status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get(doc.id)).toMatchObject({ status: "processing", version: 1 })
    expect(store.workflowEvents.filter((event) => event.documentId === doc.id)).toHaveLength(1)
    expect(
      store.audit.filter((entry) => entry.action === "document_workflow_transition" && entry.target === doc.id)
    ).toHaveLength(1)
  })

  it("reports a missing document as unknown_document and writes nothing", async () => {
    const store = newStore()
    const repos = createMemoryRepositories(store)
    const result = await repos.workflow.transitionIfCurrent(input())
    expect(result).toMatchObject({ ok: false, status: 404, code: "unknown_document" })
    expect(store.documentWorkflow.size).toBe(0)
    expect(store.workflowEvents).toHaveLength(0)
  })

  it("treats a foreign stored document as absent", () => {
    expect(viewStoredDocument(doc.id, { ...doc, firmId: "firmB" }, "firmA").kind).toBe("foreign")
  })
})

const workflowRow = {
  documentId: doc.id,
  firmId: "firmA",
  matterId: doc.matterId,
  status: "review_required" as const,
  reviewerId: "associate_a",
  updatedAt: 1,
  version: 1,
}

function assignInput(overrides: Partial<AssignReviewerPlanInput> = {}): AssignReviewerPlanInput {
  return {
    firmId: "firmA",
    actorId: "partner_a",
    documentId: doc.id,
    reviewerId: "associate_a",
    expectedStatus: "queued",
    expectedVersion: 0,
    observedClassification: "internal",
    observedMatterId: "matter-1",
    eventId: "wfe_assign",
    auditId: "aud_assign",
    now: 1_700_000_000_000,
    ...overrides,
  }
}

function reviewInput(overrides: Partial<ReviewDecisionPlanInput> = {}): ReviewDecisionPlanInput {
  return {
    ...assignInput(),
    expectedStatus: "review_required",
    expectedVersion: 1,
    expectedReviewerId: "associate_a",
    actorRole: "partner",
    decision: "confirm_classification",
    eventId: "wfe_review",
    auditId: "aud_review",
    ...overrides,
  }
}

describe("assign and review compare-and-swap", () => {
  it("lets exactly one of two same-generation assigns commit and never lowers the version", async () => {
    const store = newStore()
    store.documents.set(doc.id, { ...doc })
    const repos = createMemoryRepositories(store)
    const [first, second] = await Promise.all([
      repos.workflow.assignIfCurrent(assignInput({ eventId: "wfe_a", auditId: "aud_a" })),
      repos.workflow.assignIfCurrent(assignInput({ eventId: "wfe_b", auditId: "aud_b", reviewerId: "partner_a" })),
    ])
    const wins = [first, second].filter((result) => result.ok)
    expect(wins).toHaveLength(1)
    expect([first, second].find((result) => !result.ok)).toMatchObject({ status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get(doc.id)?.version).toBe(1)
    const again = await repos.workflow.assignIfCurrent(assignInput({ eventId: "wfe_c", auditId: "aud_c" }))
    expect(again).toMatchObject({ ok: false, status: 409 })
    expect(store.documentWorkflow.get(doc.id)?.version).toBe(1)
  })

  it("refuses a review after the reviewer changed and leaves the version unchanged", async () => {
    const store = newStore()
    store.documents.set(doc.id, { ...doc })
    store.documentWorkflow.set(doc.id, { ...workflowRow })
    const repos = createMemoryRepositories(store)
    const stale = await repos.workflow.reviewIfCurrent(
      reviewInput({ expectedReviewerId: "partner_a" })
    )
    expect(stale).toMatchObject({ ok: false, status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get(doc.id)?.version).toBe(1)
    expect(store.workflowEvents).toHaveLength(0)
  })

  it("refuses to re-decide a completed row and leaves the version unchanged", async () => {
    const store = newStore()
    store.documents.set(doc.id, { ...doc })
    store.documentWorkflow.set(doc.id, { ...workflowRow, status: "complete", version: 4 })
    const repos = createMemoryRepositories(store)
    const again = await repos.workflow.reviewIfCurrent(
      reviewInput({ expectedStatus: "complete", expectedVersion: 4 })
    )
    expect(again).toMatchObject({ ok: false, status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get(doc.id)).toMatchObject({ status: "complete", version: 4 })
    expect(store.workflowEvents).toHaveLength(0)
  })

  it("confirms at the next version and declassifies in the same write", async () => {
    const confirmed = planReviewDecision(
      { kind: "row", row: doc },
      { kind: "row", row: workflowRow },
      reviewInput()
    )
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.row.version).toBe(2)
    expect(confirmed.row.version).toBeGreaterThan(workflowRow.version)

    const store = newStore()
    store.documents.set(doc.id, { ...doc })
    store.documentWorkflow.set(doc.id, { ...workflowRow })
    const repos = createMemoryRepositories(store)
    const decided = await repos.workflow.reviewIfCurrent(
      reviewInput({
        decision: "declassify",
        nextClassification: "internal",
        reason: "packet",
        eventId: "wfe_down",
        auditId: "aud_down",
      })
    )
    expect(decided.ok).toBe(true)
    if (!decided.ok) return
    expect(decided.row.version).toBe(2)
    expect(store.documents.get(doc.id)?.classification).toBe("internal")
    expect(store.documentWorkflow.get(doc.id)?.status).toBe("complete")
  })

  it("refuses to backfill copied matter ids unless the Firestore emulator is the target", async () => {
    const previous = process.env.FIRESTORE_EMULATOR_HOST
    delete process.env.FIRESTORE_EMULATOR_HOST
    try {
      await expect(backfillStaleDocumentMatterCopies({} as never)).rejects.toThrow(/FIRESTORE_EMULATOR_HOST/)
    } finally {
      if (previous !== undefined) process.env.FIRESTORE_EMULATOR_HOST = previous
    }
  })

  it("a successful assign version is exactly the previous version plus one", () => {
    const plan = planAssignReviewer({ kind: "row", row: doc }, { kind: "absent" }, assignInput())
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.row.version).toBe(1)
    expect(plan.row.status).toBe("review_required")
  })
})
