import { declassify } from "@/platform/classification/declassify"
import { DocumentMalformedError } from "@/platform/d1/documentRecord"
import { canReadDocument } from "@/platform/p5/documentAccess"
import { markAuditRowPersisted } from "@/platform/audit/requestAudit"
import { PublicError } from "@/platform/http/publicError"
import { isClassification, type Classification } from "@/platform/p1/types"
import type { SpineRepositories } from "@/platform/persistence/spineRepositories"
import {
  rankOf, rankOfStoredOrMax,
  type AuditEntry,
  type DocumentRecord,
  type DocumentWorkflow,
  type SpineStore,
  type User,
  type WorkflowEvent,
  type WorkflowOpsActivityRow,
  type WorkflowStatus,
} from "@/platform/spine/store"

const TRANSITIONS: Record<WorkflowStatus, WorkflowStatus[]> = {
  queued: ["processing", "review_required"],
  processing: ["review_required", "complete"],
  review_required: ["processing", "complete"],
  complete: ["complete"],
}

function assertWorkflowActorRole(role: string): void {
  if (role === "client" || role === "intern" || role === "accounts") {
    throw new PublicError("actor role not allowed for workflow actions")
  }
}

function isUserVisibleForDocument(
  store: SpineStore,
  user: User,
  doc: DocumentRecord
): boolean {
  return canReadDocument(store, user, doc)
}

export function ensureWorkflowRow(
  store: SpineStore,
  doc: DocumentRecord
): DocumentWorkflow {
  const existing = store.documentWorkflow.get(doc.id)
  if (existing) return existing
  const row: DocumentWorkflow = {
    documentId: doc.id,
    firmId: doc.firmId,
    matterId: doc.matterId,
    status: "queued",
    reviewerId: null,
    updatedAt: Date.now(),
  }
  store.documentWorkflow.set(doc.id, row)
  return row
}

function requireActorAndDocument(
  store: SpineStore,
  actorId: string,
  documentId: string
): { actor: User; doc: DocumentRecord; row: DocumentWorkflow } {
  const actor = store.users.get(actorId)
  if (!actor) throw new PublicError("unknown actor")
  assertWorkflowActorRole(actor.role)
  // FA-F13-039: in-process reads here follow member/matter sync on the route; Firestore-mode POST
  // paths re-validate with repos.documents.get (FA-F13-026/037). No cache-before-Firestore merge.
  const doc = store.documents.get(documentId)
  if (!doc) throw new PublicError("unknown document")
  if (!isUserVisibleForDocument(store, actor, doc)) {
    throw new PublicError("actor not permitted for this document")
  }
  const row = ensureWorkflowRow(store, doc)
  return { actor, doc, row }
}

export function transitionWorkflowStatus(
  store: SpineStore,
  input: {
    actorId: string
    documentId: string
    nextStatus: WorkflowStatus
    reason?: string
  }
): DocumentWorkflow {
  const { actor, doc, row } = requireActorAndDocument(
    store,
    input.actorId,
    input.documentId
  )
  if (row.status === "complete" && input.nextStatus === "complete") {
    throw new PublicError("workflow conflict", "workflow_conflict", 409)
  }
  if (!TRANSITIONS[row.status].includes(input.nextStatus)) {
    throw new PublicError(`invalid transition: ${row.status} -> ${input.nextStatus}`)
  }
  row.status = input.nextStatus
  row.updatedAt = Date.now()
  store.audit.push({
    action: "document_workflow_transition",
    actorId: actor.id,
    target: doc.id,
    classification: doc.classification,
    reason: input.reason ?? `${row.status}`,
  })
  store.workflowEvents.push({
    id: store.id("wfe"),
    documentId: doc.id,
    firmId: doc.firmId,
    matterId: doc.matterId,
    actorId: actor.id,
    action: "status_transition",
    status: row.status,
    classification: doc.classification,
    reason: input.reason,
    at: Date.now(),
  })
  return row
}

export function assignReviewer(
  store: SpineStore,
  input: {
    actorId: string
    documentId: string
    reviewerId: string
  }
): DocumentWorkflow {
  const { actor, doc, row } = requireActorAndDocument(
    store,
    input.actorId,
    input.documentId
  )
  const reviewer = store.users.get(input.reviewerId)
  if (!reviewer) throw new PublicError("unknown reviewer")
  if (reviewer.firmId !== doc.firmId) throw new PublicError("cross-firm reviewer denied")
  if (reviewer.role === "client" || reviewer.role === "intern" || reviewer.role === "accounts") {
    throw new PublicError("reviewer role not allowed")
  }
  if (rankOf(reviewer.clearanceLevel) < rankOfStoredOrMax(doc.classification)) {
    throw new PublicError("reviewer clearance too low")
  }
  if (doc.matterId && !store.members.has(store.memberKey(doc.matterId, reviewer.id))) {
    throw new PublicError("reviewer is not a member of this matter")
  }
  if (!canReadDocument(store, reviewer, doc)) {
    throw new PublicError("reviewer not permitted for this document")
  }
  row.reviewerId = reviewer.id
  row.updatedAt = Date.now()
  if (row.status === "queued") row.status = "review_required"
  store.audit.push({
    action: "document_workflow_assign_reviewer",
    actorId: actor.id,
    target: doc.id,
    classification: doc.classification,
    reason: reviewer.id,
  })
  store.workflowEvents.push({
    id: store.id("wfe"),
    documentId: doc.id,
    firmId: doc.firmId,
    matterId: doc.matterId,
    actorId: actor.id,
    action: "reviewer_assigned",
    status: row.status,
    classification: doc.classification,
    reason: reviewer.id,
    at: Date.now(),
  })
  return row
}

export function applyReviewDecision(
  store: SpineStore,
  input: {
    actorId: string
    documentId: string
    decision: "confirm_classification" | "declassify"
    nextClassification?: string
    reason?: string
  }
): DocumentWorkflow {
  const { actor, doc, row } = requireActorAndDocument(
    store,
    input.actorId,
    input.documentId
  )
  if (row.reviewerId && row.reviewerId !== actor.id && actor.role !== "partner") {
    throw new PublicError("only assigned reviewer or partner may submit review decision")
  }
  if (input.decision === "confirm_classification") {
    row.status = "complete"
    row.updatedAt = Date.now()
    store.audit.push({
      action: "document_classification_confirm",
      actorId: actor.id,
      target: doc.id,
      classification: doc.classification,
      reason: input.reason,
    })
    store.workflowEvents.push({
      id: store.id("wfe"),
      documentId: doc.id,
      firmId: doc.firmId,
      matterId: doc.matterId,
      actorId: actor.id,
      action: "classification_confirmed",
      status: row.status,
      classification: doc.classification,
      reason: input.reason,
      at: Date.now(),
    })
    return row
  }

  if (!isClassification(input.nextClassification)) {
    throw new PublicError("nextClassification must be a rank-0–4 label")
  }
  if (!input.reason?.trim()) {
    throw new PublicError("declassify decision requires a reason")
  }
  const next = input.nextClassification as Classification
  declassify(store, doc.id, next, actor.id, input.reason)
  const updated = store.documents.get(doc.id)
  if (!updated) throw new PublicError("document missing after declassify")
  row.status = "complete"
  row.updatedAt = Date.now()
  store.workflowEvents.push({
    id: store.id("wfe"),
    documentId: doc.id,
    firmId: doc.firmId,
    matterId: doc.matterId,
    actorId: actor.id,
    action: "classification_declassified",
    status: row.status,
    classification: updated.classification,
    reason: input.reason,
    at: Date.now(),
  })
  return row
}

type WorkflowRepos = Pick<SpineRepositories, "documents" | "workflow">

const ASSIGN_BARRIER_HOOK = Symbol.for("sikander.workflowAssignBarrier")

/**
 * The two-server harness sets a barrier flag and registers the overlap hook
 * before the server accepts traffic. This module does not load that hook.
 * A hosted process, or one without the emulator, throws and does not call a
 * hook even if one is present. Assign overlaps when either flag is set.
 * Status and review overlap only for the race flag, so a single transition
 * in the assign suite does not wait.
 */
async function waitForWorkflowPeer(documentId: string, kind: "assign" | "race"): Promise<void> {
  const assignArmed = process.env.SIKANDER_WORKFLOW_ASSIGN_BARRIER === "1"
  const raceArmed = process.env.SIKANDER_WORKFLOW_RACE_BARRIER === "1"
  if (kind === "race" ? !raceArmed : !assignArmed && !raceArmed) return
  if (process.env.NODE_ENV === "production" || !process.env.FIRESTORE_EMULATOR_HOST?.trim()) {
    throw new PublicError("assign overlap barrier refused")
  }
  const hook = (globalThis as Record<symbol, unknown>)[ASSIGN_BARRIER_HOOK]
  if (typeof hook !== "function") throw new PublicError("assign overlap barrier refused")
  await hook(documentId)
}

/**
 * E2E-API-002: the document and its workflow row come from the durable
 * repository, then replace the process cache. A malformed stored document is
 * not treated as a cache hit.
 */
export async function loadDurableWorkflowDocument(
  store: SpineStore,
  repos: WorkflowRepos,
  actor: User,
  documentId: string
): Promise<DocumentRecord> {
  let doc: DocumentRecord | null
  try {
    doc = await repos.documents.get(documentId, actor.firmId)
  } catch (err) {
    if (err instanceof DocumentMalformedError) {
      store.documents.delete(documentId)
      store.documentWorkflow.delete(documentId)
      throw new PublicError("unknown document", "unknown_document", 404)
    }
    throw err
  }
  if (!doc) {
    const cached = store.documents.get(documentId)
    // A firm-scoped miss must not drop another firm's cached row. Same-process
    // callers still get the permission denial the tenancy gate asserts.
    if (cached && cached.firmId !== actor.firmId) {
      throw new PublicError("actor not permitted for this document")
    }
    store.documents.delete(documentId)
    store.documentWorkflow.delete(documentId)
    throw new PublicError("unknown document", "unknown_document", 404)
  }
  store.documents.set(doc.id, doc)
  const row = await repos.workflow.get(doc.id, actor.firmId)
  if (row) store.documentWorkflow.set(doc.id, { ...row, version: row.version ?? 0 })
  else store.documentWorkflow.delete(doc.id)
  return doc
}

function mirrorTransition(
  store: SpineStore,
  plan: {
    row: DocumentWorkflow
    event: WorkflowEvent
    audit: AuditEntry
    activity: WorkflowOpsActivityRow
    documentClassification?: Classification
  }
): void {
  store.documentWorkflow.set(plan.row.documentId, plan.row)
  if (!store.workflowEvents.some((event) => event.id === plan.event.id)) {
    store.workflowEvents.push(plan.event)
  }
  if (!store.audit.some((entry) => entry.id === plan.audit.id)) {
    markAuditRowPersisted(plan.audit)
    store.audit.push(plan.audit)
  } else {
    markAuditRowPersisted(plan.audit)
  }
  if (!store.workflowOpsActivity.has(plan.activity.id)) {
    store.workflowOpsActivity.set(plan.activity.id, plan.activity)
  }
  if (plan.documentClassification) {
    const cached = store.documents.get(plan.row.documentId)
    if (cached && cached.firmId === plan.row.firmId) cached.classification = plan.documentClassification
  }
}

/**
 * Status change against the durable row. The repository re-checks status and
 * version inside one transaction (Firestore) or one synchronous turn (memory).
 * The process cache is updated only after that commit.
 */
export async function transitionDocumentWorkflow(
  store: SpineStore,
  repos: WorkflowRepos,
  input: {
    actorId: string
    documentId: string
    nextStatus: WorkflowStatus
    reason?: string
  }
): Promise<DocumentWorkflow> {
  const actor = store.users.get(input.actorId)
  if (!actor) throw new PublicError("unknown actor")
  assertWorkflowActorRole(actor.role)
  const doc = await loadDurableWorkflowDocument(store, repos, actor, input.documentId)
  if (!canReadDocument(store, actor, doc)) {
    throw new PublicError("actor not permitted for this document")
  }
  const current = store.documentWorkflow.get(doc.id)
  await waitForWorkflowPeer(doc.id, "race")
  const result = await repos.workflow.transitionIfCurrent({
    firmId: actor.firmId,
    actorId: actor.id,
    documentId: doc.id,
    nextStatus: input.nextStatus,
    reason: input.reason,
    expectedStatus: current?.status ?? "queued",
    expectedVersion: current?.version ?? 0,
    observedClassification: doc.classification,
    observedMatterId: doc.matterId,
    eventId: store.id("wfe"),
    auditId: store.id("aud"),
    now: Date.now(),
  })
  if (!result.ok) {
    throw new PublicError(result.message, result.code, result.status)
  }
  mirrorTransition(store, result)
  return result.row
}

function assertAssignableReviewer(store: SpineStore, doc: DocumentRecord, reviewerId: string): User {
  const reviewer = store.users.get(reviewerId)
  if (!reviewer) throw new PublicError("unknown reviewer")
  if (reviewer.firmId !== doc.firmId) throw new PublicError("cross-firm reviewer denied")
  if (reviewer.role === "client" || reviewer.role === "intern" || reviewer.role === "accounts") {
    throw new PublicError("reviewer role not allowed")
  }
  if (rankOf(reviewer.clearanceLevel) < rankOfStoredOrMax(doc.classification)) {
    throw new PublicError("reviewer clearance too low")
  }
  if (doc.matterId && !store.members.has(store.memberKey(doc.matterId, reviewer.id))) {
    throw new PublicError("reviewer is not a member of this matter")
  }
  if (!canReadDocument(store, reviewer, doc)) throw new PublicError("reviewer not permitted for this document")
  return reviewer
}

/** Assign a reviewer on the durable generation. A lost race leaves the stored version unchanged. */
export async function assignDocumentWorkflow(
  store: SpineStore,
  repos: WorkflowRepos,
  input: { actorId: string; documentId: string; reviewerId: string }
): Promise<DocumentWorkflow> {
  const actor = store.users.get(input.actorId)
  if (!actor) throw new PublicError("unknown actor")
  assertWorkflowActorRole(actor.role)
  const doc = await loadDurableWorkflowDocument(store, repos, actor, input.documentId)
  if (!canReadDocument(store, actor, doc)) throw new PublicError("actor not permitted for this document")
  const reviewer = assertAssignableReviewer(store, doc, input.reviewerId)
  const current = store.documentWorkflow.get(doc.id)
  await waitForWorkflowPeer(doc.id, "assign")
  const result = await repos.workflow.assignIfCurrent({
    firmId: actor.firmId,
    actorId: actor.id,
    documentId: doc.id,
    reviewerId: reviewer.id,
    expectedStatus: current?.status ?? "queued",
    expectedVersion: current?.version ?? 0,
    observedClassification: doc.classification,
    observedMatterId: doc.matterId,
    eventId: store.id("wfe"),
    auditId: store.id("aud"),
    now: Date.now(),
  })
  if (!result.ok) throw new PublicError(result.message, result.code, result.status)
  mirrorTransition(store, result)
  return result.row
}

/** Review decision on the durable generation. A completed row and a stale reviewer are conflicts. */
export async function reviewDocumentWorkflow(
  store: SpineStore,
  repos: WorkflowRepos,
  input: {
    actorId: string
    documentId: string
    decision: "confirm_classification" | "declassify"
    nextClassification?: string
    reason?: string
  }
): Promise<DocumentWorkflow> {
  const actor = store.users.get(input.actorId)
  if (!actor) throw new PublicError("unknown actor")
  assertWorkflowActorRole(actor.role)
  const doc = await loadDurableWorkflowDocument(store, repos, actor, input.documentId)
  if (!canReadDocument(store, actor, doc)) throw new PublicError("actor not permitted for this document")
  const current = store.documentWorkflow.get(doc.id)
  await waitForWorkflowPeer(doc.id, "race")
  if (current?.reviewerId && current.reviewerId !== actor.id && actor.role !== "partner") {
    throw new PublicError("only assigned reviewer or partner may submit review decision")
  }
  if (input.decision === "declassify") {
    if (actor.role !== "partner") throw new PublicError("declassify is partner-only")
    if (!isClassification(input.nextClassification)) {
      throw new PublicError("nextClassification must be a rank-0–4 label")
    }
    if (!input.reason?.trim()) throw new PublicError("declassify decision requires a reason")
  }
  const result = await repos.workflow.reviewIfCurrent({
    firmId: actor.firmId,
    actorId: actor.id,
    documentId: doc.id,
    expectedStatus: current?.status ?? "queued",
    expectedVersion: current?.version ?? 0,
    expectedReviewerId: current?.reviewerId ?? null,
    actorRole: actor.role,
    decision: input.decision,
    nextClassification: input.nextClassification,
    reason: input.reason,
    observedClassification: doc.classification,
    observedMatterId: doc.matterId,
    eventId: store.id("wfe"),
    auditId: store.id("aud"),
    now: Date.now(),
  })
  if (!result.ok) throw new PublicError(result.message, result.code, result.status)
  mirrorTransition(store, result)
  return result.row
}
