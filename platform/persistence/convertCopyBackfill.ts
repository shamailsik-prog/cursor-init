/**
 * Convert backfill. convertToMatter used to write only documents/{id}.matterId.
 * Copies that still have a null or absent matterId stay on the loose-vault path
 * under a rules file that does not derive scope from the document
 * (copiedDocumentMatterId). This plans the same writes as writeDocumentMatterCopies:
 * a same-firm copy whose document now names one matter receives that matterId.
 * A document that is still loose is left. A missing document is left. Conflicting
 * or unreadable matter ids are blocked and nothing is written for that row.
 */
import { createHash } from "node:crypto"
import type { RestrictedLabelRow } from "@/platform/persistence/restrictedRowLabelBackfill"

export const CONVERT_COPY_COLLECTIONS = [
  "document_workflow",
  "workflow_events",
  "workflow_ops_activity",
  "document_versions",
  "jobs",
  "ocr_texts",
  "evidence_items",
  "custody_events",
  "committee_outputs",
  "audit_log",
] as const

export type ConvertCopyCollection = (typeof CONVERT_COPY_COLLECTIONS)[number]

export type ConvertCopyStamp = {
  collection: ConvertCopyCollection
  id: string
  matterId: string
  documentIds: readonly string[]
}

export type ConvertCopyPlan = {
  stamps: ConvertCopyStamp[]
  alreadySet: string[]
  left: string[]
  blocked: string[]
}

export type ConvertCopyInput = {
  documents: readonly RestrictedLabelRow[]
  documentWorkflow?: readonly RestrictedLabelRow[]
  workflowEvents?: readonly RestrictedLabelRow[]
  workflowOpsActivity?: readonly RestrictedLabelRow[]
  documentVersions?: readonly RestrictedLabelRow[]
  jobs?: readonly RestrictedLabelRow[]
  ocrTexts?: readonly RestrictedLabelRow[]
  evidenceItems?: readonly RestrictedLabelRow[]
  custodyEvents?: readonly RestrictedLabelRow[]
  committeeOutputs?: readonly RestrictedLabelRow[]
  auditLog?: readonly RestrictedLabelRow[]
}

type DocState = { kind: "bound"; matterId: string } | { kind: "loose" } | { kind: "skip" } | { kind: "bad" }

function rowKey(collection: string, id: string): string {
  return `${collection}/${id}`
}

function firmIdOf(data: Record<string, unknown>): string | undefined {
  return typeof data.firmId === "string" && data.firmId.length > 0 ? data.firmId : undefined
}

/** Null or a missing field is the pre-convert copy. Any other value is already set or unreadable. */
export function matterFieldState(data: Record<string, unknown>): "stale" | "set" | "bad" {
  if (!("matterId" in data) || data.matterId === null) return "stale"
  if (typeof data.matterId === "string" && data.matterId.length > 0) return "set"
  return "bad"
}

function documentState(document: Record<string, unknown> | undefined, firmId: string): DocState {
  if (!document) return { kind: "skip" }
  if (firmIdOf(document) !== firmId) return { kind: "skip" }
  const state = matterFieldState(document)
  if (state === "stale") return { kind: "loose" }
  if (state === "bad") return { kind: "bad" }
  return { kind: "bound", matterId: document.matterId as string }
}

function combine(states: readonly DocState[]): { matterId: string } | "left" | "blocked" {
  if (states.length === 0) return "left"
  if (states.some((state) => state.kind === "bad")) return "blocked"
  const bound = states.filter((state): state is { kind: "bound"; matterId: string } => state.kind === "bound")
  const loose = states.filter((state) => state.kind === "loose")
  const skipped = states.filter((state) => state.kind === "skip")
  if (skipped.length > 0 && bound.length === 0 && loose.length === 0) return "left"
  if (skipped.length > 0) return "blocked"
  if (bound.length === 0) return "left"
  if (loose.length > 0) return "blocked"
  const matterId = bound[0]?.matterId
  if (!matterId || bound.some((state) => state.matterId !== matterId)) return "blocked"
  return { matterId }
}

function idsOf(value: unknown): string[] | "bad" | "none" {
  if (value === undefined || value === null) return "none"
  if (!Array.isArray(value)) return "bad"
  if (value.length === 0) return "none"
  if (!value.every((id) => typeof id === "string" && id.length > 0)) return "bad"
  return value
}

function auditDocumentId(target: unknown, documents: ReadonlyMap<string, Record<string, unknown>>): string | "none" {
  if (typeof target !== "string" || target.length === 0) return "none"
  if (target.startsWith("documents/")) {
    const id = target.slice("documents/".length)
    return id.length > 0 ? id : "none"
  }
  return documents.has(target) ? target : "none"
}

function documentIdsFor(
  collection: ConvertCopyCollection,
  row: RestrictedLabelRow,
  documents: ReadonlyMap<string, Record<string, unknown>>
): string[] | "left" | "blocked" {
  if (collection === "document_workflow") {
    const named = row.data.documentId
    if (named === undefined || named === null || named === "") return [row.id]
    if (named !== row.id) return "blocked"
    return [row.id]
  }
  if (collection === "committee_outputs") {
    const ids = idsOf(row.data.documentIds)
    if (ids === "bad") return "blocked"
    if (ids === "none") return "left"
    return ids
  }
  if (collection === "audit_log") {
    const id = auditDocumentId(row.data.target, documents)
    return id === "none" ? "left" : [id]
  }
  const documentId = row.data.documentId
  if (typeof documentId !== "string" || documentId.length === 0) return "left"
  return [documentId]
}

export function planConvertCopyBackfill(input: ConvertCopyInput): ConvertCopyPlan {
  const documents = new Map(input.documents.map((row) => [row.id, row.data]))
  const stamps: ConvertCopyStamp[] = []
  const alreadySet: string[] = []
  const left: string[] = []
  const blocked: string[] = []
  const groups: Array<[ConvertCopyCollection, readonly RestrictedLabelRow[]]> = [
    ["document_workflow", input.documentWorkflow ?? []],
    ["workflow_events", input.workflowEvents ?? []],
    ["workflow_ops_activity", input.workflowOpsActivity ?? []],
    ["document_versions", input.documentVersions ?? []],
    ["jobs", input.jobs ?? []],
    ["ocr_texts", input.ocrTexts ?? []],
    ["evidence_items", input.evidenceItems ?? []],
    ["custody_events", input.custodyEvents ?? []],
    ["committee_outputs", input.committeeOutputs ?? []],
    ["audit_log", input.auditLog ?? []],
  ]
  for (const [collection, rows] of groups) {
    for (const row of rows) {
      const key = rowKey(collection, row.id)
      const field = matterFieldState(row.data)
      if (field === "set") {
        alreadySet.push(key)
        continue
      }
      if (field === "bad") {
        blocked.push(key)
        continue
      }
      const ids = documentIdsFor(collection, row, documents)
      if (ids === "left") {
        left.push(key)
        continue
      }
      if (ids === "blocked") {
        blocked.push(key)
        continue
      }
      const firmId = firmIdOf(row.data)
      if (!firmId) {
        blocked.push(key)
        continue
      }
      const resolved = combine(ids.map((id) => documentState(documents.get(id), firmId)))
      if (resolved === "left") {
        left.push(key)
        continue
      }
      if (resolved === "blocked") {
        blocked.push(key)
        continue
      }
      stamps.push({ collection, id: row.id, matterId: resolved.matterId, documentIds: ids })
    }
  }
  return { stamps, alreadySet, left, blocked }
}

export function formatConvertCopyDryRun(plan: ConvertCopyPlan): string {
  const lines = [
    `[backfill-convert-document-copies] dry-run pending=${plan.stamps.length} alreadySet=${plan.alreadySet.length} left=${plan.left.length} blocked=${plan.blocked.length}`,
  ]
  for (const collection of CONVERT_COPY_COLLECTIONS) {
    const pending = plan.stamps.filter((stamp) => stamp.collection === collection).length
    const already = plan.alreadySet.filter((key) => key.startsWith(`${collection}/`)).length
    const idle = plan.left.filter((key) => key.startsWith(`${collection}/`)).length
    const held = plan.blocked.filter((key) => key.startsWith(`${collection}/`)).length
    lines.push(
      `[backfill-convert-document-copies] collection ${collection} pending=${pending} alreadySet=${already} left=${idle} blocked=${held}`
    )
  }
  for (const stamp of plan.stamps) {
    lines.push(`stamp ${stamp.collection}/${stamp.id} matterId=${stamp.matterId}`)
  }
  for (const key of plan.blocked) lines.push(`blocked ${key}`)
  lines.push(
    `[backfill-convert-document-copies] summary pending=${plan.stamps.length} alreadySet=${plan.alreadySet.length} left=${plan.left.length} blocked=${plan.blocked.length}`
  )
  return lines.join("\n")
}

/** Digest of the collections and counts, including rows that stay left. */
export function convertCopyPlanDigest(plan: ConvertCopyPlan): string {
  const payload = {
    pending: plan.stamps.length,
    blocked: plan.blocked.length,
    left: plan.left.length,
    alreadySet: plan.alreadySet.length,
    byCollection: CONVERT_COPY_COLLECTIONS.map((name) => ({
      name,
      pending: plan.stamps.filter((stamp) => stamp.collection === name).length,
      left: plan.left.filter((key) => key.startsWith(`${name}/`)).length,
      blocked: plan.blocked.filter((key) => key.startsWith(`${name}/`)).length,
    })),
  }
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}
