/**
 * E2E-API-002: one document-workflow status change, decided from the rows a
 * transaction just read. Both repository adapters commit the plan or nothing.
 * The planner does not touch a store.
 */
import { readDocumentRecord } from "@/platform/d1/documentRecord"
import { isClassification } from "@/platform/p1/types"
import { buildWorkflowEventActivityRow } from "@/platform/persistence/workflowOpsActivity"
import type {
  AuditEntry,
  Classification,
  DocumentRecord,
  DocumentWorkflow,
  WorkflowEvent,
  WorkflowOpsActivityRow,
  WorkflowStatus,
} from "@/platform/spine/store"

export const UNKNOWN_DOCUMENT_CODE = "unknown_document"
export const WORKFLOW_CONFLICT_CODE = "workflow_conflict"
export const INVALID_TRANSITION_CODE = "invalid_transition"

const WORKFLOW_STATUSES: readonly WorkflowStatus[] = [
  "queued",
  "processing",
  "review_required",
  "complete",
]

const TRANSITIONS: Record<WorkflowStatus, readonly WorkflowStatus[]> = {
  queued: ["processing", "review_required"],
  processing: ["review_required", "complete"],
  review_required: ["processing", "complete"],
  complete: [],
}

export type DocumentWorkflowTransitionInput = {
  firmId: string
  actorId: string
  documentId: string
  nextStatus: WorkflowStatus
  reason?: string
  expectedStatus: WorkflowStatus
  expectedVersion: number
  observedClassification: Classification
  observedMatterId: string | null
  eventId: string
  auditId: string
  now: number
}

export type StoredDocumentView =
  | { kind: "absent" }
  | { kind: "foreign" }
  | { kind: "malformed" }
  | { kind: "tombstoned" }
  | { kind: "row"; row: DocumentRecord }

export type StoredWorkflowView =
  | { kind: "absent" }
  | { kind: "foreign" }
  | { kind: "malformed" }
  | { kind: "row"; row: DocumentWorkflow }

export type DocumentWorkflowTransitionFailure = {
  ok: false
  status: 400 | 404 | 409
  code: string
  message: string
}

export type DocumentWorkflowTransitionSuccess = {
  ok: true
  row: DocumentWorkflow
  event: WorkflowEvent
  audit: AuditEntry
  activity: WorkflowOpsActivityRow
  /** Set only when the same transaction changes the document's classification. */
  documentClassification?: Classification
}

export type DocumentWorkflowTransitionResult =
  | DocumentWorkflowTransitionSuccess
  | DocumentWorkflowTransitionFailure

function fail(
  status: DocumentWorkflowTransitionFailure["status"],
  code: string,
  message: string
): DocumentWorkflowTransitionFailure {
  return { ok: false, status, code, message }
}

function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return typeof value === "string" && (WORKFLOW_STATUSES as readonly string[]).includes(value)
}

/** A documents/{id} snapshot, as the transition transaction read it. */
export function viewStoredDocument(
  id: string,
  data: unknown,
  firmId: string
): StoredDocumentView {
  if (data == null) return { kind: "absent" }
  if (typeof data !== "object" || Array.isArray(data)) return { kind: "malformed" }
  const firm = (data as { firmId?: unknown }).firmId
  if (typeof firm === "string" && firm !== firmId) return { kind: "foreign" }
  const record = readDocumentRecord(id, data)
  if (!record || record.firmId !== firmId) return { kind: "malformed" }
  return { kind: "row", row: record }
}

/** A document_workflow/{documentId} snapshot. A missing version is generation 0. */
export function viewStoredWorkflow(data: unknown, firmId: string): StoredWorkflowView {
  if (data == null) return { kind: "absent" }
  if (typeof data !== "object" || Array.isArray(data)) return { kind: "malformed" }
  const raw = data as Record<string, unknown>
  if (typeof raw.firmId !== "string") return { kind: "malformed" }
  if (raw.firmId !== firmId) return { kind: "foreign" }
  if (!isWorkflowStatus(raw.status)) return { kind: "malformed" }
  if (
    raw.version !== undefined &&
    (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 0)
  ) {
    return { kind: "malformed" }
  }
  if (raw.matterId !== null && typeof raw.matterId !== "string") return { kind: "malformed" }
  if (raw.reviewerId !== null && raw.reviewerId !== undefined && typeof raw.reviewerId !== "string") {
    return { kind: "malformed" }
  }
  const version = typeof raw.version === "number" ? raw.version : 0
  return {
    kind: "row",
    row: {
      documentId: typeof raw.documentId === "string" ? raw.documentId : "",
      firmId: raw.firmId,
      matterId: raw.matterId as string | null,
      status: raw.status,
      reviewerId: (raw.reviewerId as string | null | undefined) ?? null,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
      version,
    },
  }
}

/**
 * Decides the next workflow row. Callers commit `ok` plans only after this
 * returns, and only with the writes the plan names. A mismatch of status or
 * version writes nothing (409). An unknown, foreign, malformed, or tombstoned
 * document writes nothing (404).
 */
export function planWorkflowTransition(
  document: StoredDocumentView,
  workflow: StoredWorkflowView,
  input: DocumentWorkflowTransitionInput
): DocumentWorkflowTransitionResult {
  if (document.kind !== "row") {
    return fail(404, UNKNOWN_DOCUMENT_CODE, "unknown document")
  }
  if (
    document.row.classification !== input.observedClassification ||
    document.row.matterId !== input.observedMatterId
  ) {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  if (workflow.kind === "foreign" || workflow.kind === "malformed") {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }

  const currentStatus: WorkflowStatus = workflow.kind === "row" ? workflow.row.status : "queued"
  const currentVersion = workflow.kind === "row" ? (workflow.row.version ?? 0) : 0
  if (input.expectedStatus !== currentStatus || input.expectedVersion !== currentVersion) {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  if (currentStatus === "complete" && input.nextStatus === "complete") {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  if (!TRANSITIONS[currentStatus].includes(input.nextStatus)) {
    return fail(
      400,
      INVALID_TRANSITION_CODE,
      `invalid transition: ${currentStatus} -> ${input.nextStatus}`
    )
  }

  const row: DocumentWorkflow = {
    documentId: document.row.id,
    firmId: document.row.firmId,
    matterId: document.row.matterId,
    status: input.nextStatus,
    reviewerId: workflow.kind === "row" ? workflow.row.reviewerId : null,
    updatedAt: input.now,
    version: currentVersion + 1,
  }
  const event: WorkflowEvent = {
    id: input.eventId,
    documentId: document.row.id,
    firmId: document.row.firmId,
    matterId: document.row.matterId,
    actorId: input.actorId,
    action: "status_transition",
    status: input.nextStatus,
    classification: document.row.classification,
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    at: input.now,
  }
  const audit: AuditEntry = {
    id: input.auditId,
    firmId: document.row.firmId,
    action: "document_workflow_transition",
    actorId: input.actorId,
    target: document.row.id,
    classification: document.row.classification,
    reason: input.reason ?? input.nextStatus,
    at: input.now,
  }
  const activity = buildWorkflowEventActivityRow(event, { sourceAction: "workflow_transition" })
  return { ok: true, row, event, audit, activity }
}

type WorkflowWriteBase = {
  firmId: string
  actorId: string
  documentId: string
  expectedStatus: WorkflowStatus
  expectedVersion: number
  observedClassification: Classification
  observedMatterId: string | null
  eventId: string
  auditId: string
  now: number
}

export type AssignReviewerPlanInput = WorkflowWriteBase & { reviewerId: string }

export type ReviewDecisionPlanInput = WorkflowWriteBase & {
  expectedReviewerId: string | null
  actorRole: string
  decision: "confirm_classification" | "declassify"
  nextClassification?: string
  reason?: string
}

type CurrentWorkflow = {
  document: DocumentRecord
  status: WorkflowStatus
  version: number
  reviewerId: string | null
}

function currentWorkflow(
  document: StoredDocumentView,
  workflow: StoredWorkflowView,
  input: WorkflowWriteBase
): CurrentWorkflow | DocumentWorkflowTransitionFailure {
  if (document.kind !== "row") return fail(404, UNKNOWN_DOCUMENT_CODE, "unknown document")
  if (
    document.row.classification !== input.observedClassification ||
    document.row.matterId !== input.observedMatterId
  ) {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  if (workflow.kind === "foreign" || workflow.kind === "malformed") {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  const status: WorkflowStatus = workflow.kind === "row" ? workflow.row.status : "queued"
  const version = workflow.kind === "row" ? (workflow.row.version ?? 0) : 0
  if (input.expectedStatus !== status || input.expectedVersion !== version) {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  return {
    document: document.row,
    status,
    version,
    reviewerId: workflow.kind === "row" ? workflow.row.reviewerId : null,
  }
}

function isFailure(
  value: CurrentWorkflow | DocumentWorkflowTransitionFailure
): value is DocumentWorkflowTransitionFailure {
  return "ok" in value && value.ok === false
}

function committedRow(
  current: CurrentWorkflow,
  input: WorkflowWriteBase,
  status: WorkflowStatus,
  reviewerId: string | null
): DocumentWorkflow {
  return {
    documentId: current.document.id,
    firmId: current.document.firmId,
    matterId: current.document.matterId,
    status,
    reviewerId,
    updatedAt: input.now,
    version: current.version + 1,
  }
}

/**
 * Assign a reviewer only while status and version are still the observed
 * generation. The next version is always the current version plus one.
 */
export function planAssignReviewer(
  document: StoredDocumentView,
  workflow: StoredWorkflowView,
  input: AssignReviewerPlanInput
): DocumentWorkflowTransitionResult {
  const current = currentWorkflow(document, workflow, input)
  if (isFailure(current)) return current
  if (current.status === "complete") return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  const status: WorkflowStatus = current.status === "queued" ? "review_required" : current.status
  const row = committedRow(current, input, status, input.reviewerId)
  const event: WorkflowEvent = {
    id: input.eventId,
    documentId: current.document.id,
    firmId: current.document.firmId,
    matterId: current.document.matterId,
    actorId: input.actorId,
    action: "reviewer_assigned",
    status,
    classification: current.document.classification,
    reason: input.reviewerId,
    at: input.now,
  }
  const audit: AuditEntry = {
    id: input.auditId,
    firmId: current.document.firmId,
    action: "document_workflow_assign_reviewer",
    actorId: input.actorId,
    target: current.document.id,
    classification: current.document.classification,
    reason: input.reviewerId,
    at: input.now,
  }
  return {
    ok: true,
    row,
    event,
    audit,
    activity: buildWorkflowEventActivityRow(event, { sourceAction: "workflow_assign_reviewer" }),
  }
}

/**
 * A review decision on the observed generation. A completed row is not decided
 * again. A decision whose reviewerId is no longer the one the caller saw is
 * refused, and the stored version is left unchanged.
 */
export function planReviewDecision(
  document: StoredDocumentView,
  workflow: StoredWorkflowView,
  input: ReviewDecisionPlanInput
): DocumentWorkflowTransitionResult {
  const current = currentWorkflow(document, workflow, input)
  if (isFailure(current)) return current
  if (current.status === "complete") return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  if (current.reviewerId !== input.expectedReviewerId) {
    return fail(409, WORKFLOW_CONFLICT_CODE, "workflow conflict")
  }
  let classification = current.document.classification
  let documentClassification: Classification | undefined
  let action: WorkflowEvent["action"] = "classification_confirmed"
  let auditAction = "document_classification_confirm"
  if (input.decision === "declassify") {
    if (input.actorRole !== "partner") {
      return fail(400, INVALID_TRANSITION_CODE, "declassify is partner-only")
    }
    if (!input.reason?.trim()) {
      return fail(400, INVALID_TRANSITION_CODE, "declassify decision requires a reason")
    }
    if (!isClassification(input.nextClassification)) {
      return fail(400, INVALID_TRANSITION_CODE, "nextClassification must be a rank-0–4 label")
    }
    documentClassification = input.nextClassification
    classification = input.nextClassification
    action = "classification_declassified"
    auditAction = "declassify"
  }
  const row = committedRow(current, input, "complete", current.reviewerId)
  const event: WorkflowEvent = {
    id: input.eventId,
    documentId: current.document.id,
    firmId: current.document.firmId,
    matterId: current.document.matterId,
    actorId: input.actorId,
    action,
    status: "complete",
    classification,
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    at: input.now,
  }
  const audit: AuditEntry = {
    id: input.auditId,
    firmId: current.document.firmId,
    action: auditAction,
    actorId: input.actorId,
    target: current.document.id,
    classification,
    reason: input.reason ?? input.decision,
    at: input.now,
  }
  const success: DocumentWorkflowTransitionSuccess = {
    ok: true,
    row,
    event,
    audit,
    activity: buildWorkflowEventActivityRow(event, { sourceAction: "workflow_review_decision" }),
  }
  if (documentClassification) success.documentClassification = documentClassification
  return success
}
