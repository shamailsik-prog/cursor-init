/**
 * Module 26 — Contract Review & Risk HTTP operations.
 *
 * Permission reuses D4 draft actions on the matter: reviewContract uses
 * `draft.create`; reads, compare and export use `draft.read`.
 */

import { createHash } from "node:crypto"
import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { DraftCharsetError, requireSupportedDraftBody, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"
import { maxUploadRequestBytes } from "@/platform/http/validation"
import { adminDb } from "../../admin"
import { isContentionAbort } from "../../d1/contention"
import { decodeCursor, encodeCursor, parsePage, type Page } from "../../d1/pagination"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { requireMatterAction, requireStillPermitted } from "../drafts"
import { getContractType, isContractTypeId, type ContractTypeId } from "../contractMaker/clauseLibrary"
import { exportBytes, type ExportFormat } from "../contractMaker/exportBinary"
import { applyHints, optionalMappingHints } from "./aiFallback"
import { unifiedDiff } from "./diff"
import { detectRiskFlags } from "./flags"
import { buildMemorandum } from "./memorandum"
import { suggestRedlines } from "./redline"
import { segmentAndMap } from "./segment"
import { loadReviewSource } from "./source"
import type {
  MappedClause,
  ReviewRead,
  ReviewSource,
  ReviewView,
  RiskFlag,
  SuggestedRedline,
  VersionDiff,
} from "./types"

const reviews = () => adminDb().collection("contract_reviews")
const versions = () => adminDb().collection("contract_review_versions")
const matters = () => adminDb().collection("matters")

export const MAX_REVIEW_BODY_BYTES = 900_000
const FREE_TEXT_FLOOR: Classification = "internal"
const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

function withinClearance(raw: unknown, clearance: Classification): boolean {
  return isKnownClassification(raw) && rankOf(raw) <= rankOf(clearance)
}

function classifyForMatter(
  caller: Caller,
  matter: DocumentData,
  requested: Classification | undefined,
  extras: readonly Classification[] = []
): Classification {
  const label: unknown = matter.classification
  if (!isKnownClassification(label)) throw new HttpError(403, "clearance")
  if (matter.status === "closed") throw new HttpError(409, "matter_closed")
  if (requested !== undefined && rankOf(requested) < rankOf(label)) throw new HttpError(422, "classification_below_matter")
  const floor = requested === undefined ? [label, FREE_TEXT_FLOOR] : [label, FREE_TEXT_FLOOR, requested]
  const result = [...floor, ...extras].reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a))
  if (rankOf(caller.clearanceLevel) < rankOf(result)) throw new HttpError(403, "clearance")
  return result
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string") throw bad("invalid_title")
  try {
    const title = requireSupportedDraftTitle(value.trim()).trim()
    if (title === "") throw bad("invalid_title")
    return title
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function parseClassification(value: unknown): Classification | undefined {
  if (value === undefined) return undefined
  if (!isKnownClassification(value)) throw bad("invalid_classification")
  return value
}

function parseReviewId(value: unknown): string {
  if (typeof value !== "string" || value === "") throw bad("invalid_query")
  return value
}

function parseContractType(value: unknown): ContractTypeId | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string" || !isContractTypeId(value)) throw bad("invalid_contract_type")
  return value
}

function charset(text: string): string {
  try {
    return requireSupportedDraftBody(text)
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function reviewView(id: string, d: DocumentData): ReviewView {
  return {
    reviewId: id,
    matterId: d.matterId,
    title: d.title,
    contractTypeId: typeof d.contractTypeId === "string" && isContractTypeId(d.contractTypeId) ? d.contractTypeId : null,
    classification: d.classification,
    currentVersion: d.currentVersion,
    sourceSha256: d.sourceSha256,
    source: d.source as ReviewSource,
    analysisSource: d.analysisSource === "provider" ? "provider" : "rule_fallback",
    createdBy: d.createdBy,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  }
}

function asRead(id: string, d: DocumentData): ReviewRead {
  return {
    ...reviewView(id, d),
    sourceText: typeof d.sourceText === "string" ? d.sourceText : "",
    clauses: Array.isArray(d.clauses) ? (d.clauses as MappedClause[]) : [],
    flags: Array.isArray(d.flags) ? (d.flags as RiskFlag[]) : [],
    redlines: Array.isArray(d.redlines) ? (d.redlines as SuggestedRedline[]) : [],
    memorandumBody: typeof d.memorandumBody === "string" ? d.memorandumBody : "",
  }
}

async function loadReviewForCaller(
  caller: Caller,
  reviewId: string,
  action: "draft.read" | "draft.create"
): Promise<{ id: string; data: DocumentData }> {
  if (!isSafeDocId(reviewId)) throw notFound()
  const snap = await reviews().doc(reviewId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || typeof data.matterId !== "string") throw notFound()
  await requireMatterAction(caller, action, data.matterId)
  if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  return { id: snap.id, data }
}

function parseTimeCursor(cursor: string): { updatedAt: Timestamp; id: string; matterId: string } {
  const { sortKey, id } = decodeCursor(cursor)
  const parts = /^(\d{1,12})\.(\d{1,9}):([A-Za-z0-9_-]+)$/.exec(sortKey)
  if (!parts || !isSafeDocId(id) || !isSafeDocId(parts[3])) throw bad("invalid_cursor")
  const [seconds, nanos] = [Number(parts[1]), Number(parts[2])]
  try {
    return { updatedAt: new Timestamp(seconds, nanos), id, matterId: parts[3]! }
  } catch {
    throw bad("invalid_cursor")
  }
}

export const reviewContractOp: FirmOperation<ReviewRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.create",
  target: "contract_reviews",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    const title = parseTitle(data.title ?? "Contract review")
    const requested = parseClassification(data.classification)
    const contractTypeId = parseContractType(data.contractTypeId)
    if (contractTypeId && !getContractType(contractTypeId)) throw bad("invalid_contract_type")
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.create", matterId)
    const matter = (await matters().doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    const loaded = await loadReviewSource(caller.firmId, matterId, caller.clearanceLevel, data)
    const sourceLabels = loaded.classification ? [loaded.classification] : []
    const classification = classifyForMatter(caller, matter, requested, sourceLabels)
    const sourceText = charset(loaded.text)
    let clauses = segmentAndMap(sourceText)
    const useAi = data.useAi === true
    const hints = optionalMappingHints({
      headings: clauses.map((c) => c.heading),
      classification,
      useAi,
    })
    clauses = applyHints(clauses, hints.hints)
    const flags = detectRiskFlags(clauses, contractTypeId)
    const redlines = await suggestRedlines(caller.firmId, classification, clauses, flags)
    const memorandumBody = charset(
      buildMemorandum({
        title,
        matterId,
        contractTypeId,
        classification,
        source: loaded.source,
        analysisSource: hints.source,
        clauses,
        flags,
        redlines,
      })
    )
    const sourceSha256 = sha256Hex(sourceText)
    const ref = reviews().doc()
    const reviewId = ref.id
    audit.target = `contract_reviews/${reviewId}`
    try {
      const read = await adminDb().runTransaction(async (tx) => {
        const stamp = Timestamp.now()
        const current = await requireStillPermitted(tx, caller, "draft.create", matterId)
        classifyForMatter(caller, current, requested, sourceLabels)
        await audit.stage(tx, "allow", "ok")
        const row = {
          firmId: caller.firmId,
          matterId,
          title,
          contractTypeId,
          classification,
          currentVersion: 1,
          sourceSha256,
          source: loaded.source,
          sourceText,
          clauses,
          flags,
          redlines,
          memorandumBody,
          analysisSource: hints.source,
          createdBy: caller.uid,
          createdAt: stamp,
          updatedAt: stamp,
        }
        tx.create(ref, row)
        tx.create(versions().doc(`${reviewId}_1`), {
          firmId: caller.firmId,
          matterId,
          reviewId,
          version: 1,
          title,
          sourceSha256,
          source: loaded.source,
          sourceText,
          clauses,
          flags,
          redlines,
          memorandumBody,
          analysisSource: hints.source,
          classification,
          createdBy: caller.uid,
          createdAt: stamp,
        })
        return asRead(reviewId, row)
      })
      audit.committed()
      return read
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "review_changed")
      throw err
    }
  },
}

export const getContractReviewOp: FirmOperation<ReviewRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contract_reviews",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const reviewId = parseReviewId(data.reviewId)
    const loaded = await loadReviewForCaller(caller, reviewId, "draft.read")
    audit.target = `contract_reviews/${reviewId}`
    await audit.allow()
    return asRead(loaded.id, loaded.data)
  },
}

export const listContractReviewsOp: FirmOperation<Page<ReviewView>> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contract_reviews",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    const { limit, cursor } = parsePage(data)
    const after = cursor === null ? null : parseTimeCursor(cursor)
    if (after && after.matterId !== matterId) throw bad("invalid_cursor")
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.read", matterId)
    // Single-field matterId equality (auto-index); firmId and sort stay in-memory so this wave adds no composite.
    const snap = await reviews().where("matterId", "==", matterId).get()
    const ranked = snap.docs
      .map((doc) => ({ id: doc.id, row: doc.data() }))
      .filter((item) => item.row.firmId === caller.firmId && withinClearance(item.row.classification, caller.clearanceLevel))
      .sort((a, b) => {
        const at = a.row.updatedAt instanceof Timestamp ? a.row.updatedAt.toMillis() : 0
        const bt = b.row.updatedAt instanceof Timestamp ? b.row.updatedAt.toMillis() : 0
        return bt - at || b.id.localeCompare(a.id)
      })
    const start = after === null ? 0 : ranked.findIndex((item) => item.id === after.id)
    if (after !== null && start < 0) throw bad("invalid_cursor")
    const window = ranked.slice(after === null ? 0 : start + 1)
    const items = window.slice(0, limit)
    const more = window.length > limit
    await audit.allow()
    const last = items[items.length - 1]
    const lastStamp = last?.row.updatedAt as Timestamp | undefined
    return {
      items: items.map(({ id, row }) => reviewView(id, row)),
      nextCursor: more && last && lastStamp ? encodeCursor(`${lastStamp.seconds}.${lastStamp.nanoseconds}:${matterId}`, last.id) : null,
    }
  },
}

export const compareVersionsOp: FirmOperation<VersionDiff> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contract_reviews",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const leftId = parseReviewId(data.leftReviewId ?? data.reviewId)
    const rightId = parseReviewId(data.rightReviewId ?? data.reviewId)
    const left = await loadReviewForCaller(caller, leftId, "draft.read")
    const right = await loadReviewForCaller(caller, rightId, "draft.read")
    if (left.data.matterId !== right.data.matterId) throw bad("matter_mismatch")
    audit.target = `contract_reviews/${leftId}`
    const leftVersion = typeof data.leftVersion === "number" ? data.leftVersion : (left.data.currentVersion as number)
    const rightVersion = typeof data.rightVersion === "number" ? data.rightVersion : (right.data.currentVersion as number)
    const loadVersion = async (reviewId: string, version: number, fallback: DocumentData): Promise<DocumentData> => {
      if (version === fallback.currentVersion) return fallback
      const row = (await versions().doc(`${reviewId}_${version}`).get()).data()
      if (!row || row.firmId !== caller.firmId) throw notFound()
      return row
    }
    const leftRow = await loadVersion(leftId, leftVersion, left.data)
    const rightRow = await loadVersion(rightId, rightVersion, right.data)
    const leftClauses = Array.isArray(leftRow.clauses) ? (leftRow.clauses as MappedClause[]) : []
    const rightClauses = Array.isArray(rightRow.clauses) ? (rightRow.clauses as MappedClause[]) : []
    const leftFlags = Array.isArray(leftRow.flags) ? (leftRow.flags as RiskFlag[]) : []
    const rightFlags = Array.isArray(rightRow.flags) ? (rightRow.flags as RiskFlag[]) : []
    const leftTypes = new Map(leftClauses.map((c) => [c.clauseTypeId, c]))
    const rightTypes = new Map(rightClauses.map((c) => [c.clauseTypeId, c]))
    const clauseMapChanges: VersionDiff["clauseMapChanges"] = []
    for (const [id, clause] of leftTypes) {
      const other = rightTypes.get(id)
      if (!other) clauseMapChanges.push({ clauseTypeId: id, change: "removed", leftHeading: clause.heading, rightHeading: null })
      else if (other.heading !== clause.heading) {
        clauseMapChanges.push({ clauseTypeId: id, change: "heading_changed", leftHeading: clause.heading, rightHeading: other.heading })
      }
    }
    for (const [id, clause] of rightTypes) {
      if (!leftTypes.has(id)) clauseMapChanges.push({ clauseTypeId: id, change: "added", leftHeading: null, rightHeading: clause.heading })
    }
    const leftKinds = new Set(leftFlags.map((f) => f.kind))
    const rightKinds = new Set(rightFlags.map((f) => f.kind))
    const flagChanges: VersionDiff["flagChanges"] = []
    for (const f of leftFlags) {
      if (!rightKinds.has(f.kind)) flagChanges.push({ kind: f.kind, change: "removed", excerpt: f.excerpt })
    }
    for (const f of rightFlags) {
      if (!leftKinds.has(f.kind)) flagChanges.push({ kind: f.kind, change: "added", excerpt: f.excerpt })
    }
    await audit.allow()
    return {
      leftReviewId: leftId,
      rightReviewId: rightId,
      leftVersion,
      rightVersion,
      sourceDiff: unifiedDiff(String(leftRow.sourceText ?? ""), String(rightRow.sourceText ?? "")),
      clauseMapChanges,
      flagChanges,
    }
  },
}

export const exportRiskReportOp: FirmOperation<{
  reviewId: string
  format: ExportFormat
  filename: string
  mediaType: string
  bytesBase64: string
  verificationBanner: string
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contract_reviews",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const reviewId = parseReviewId(data.reviewId)
    const formatRaw = data.format
    if (formatRaw !== "docx" && formatRaw !== "pdf") throw bad("invalid_format")
    const loaded = await loadReviewForCaller(caller, reviewId, "draft.read")
    audit.target = `contract_reviews/${reviewId}`
    const title = loaded.data.title as string
    const body = typeof loaded.data.memorandumBody === "string" ? loaded.data.memorandumBody : ""
    const exported = exportBytes(formatRaw, title, body)
    await audit.allow()
    return {
      reviewId,
      format: formatRaw,
      filename: `${reviewId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      verificationBanner: "Every legal proposition is marked [REQUIRES VERIFICATION] unless a corpus citation is attached.",
    }
  },
}

export const REVIEW_UPLOAD_MAX_BODY_BYTES = maxUploadRequestBytes
