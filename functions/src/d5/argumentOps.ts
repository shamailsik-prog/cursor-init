/**
 * Module 19 — Arguments & Counter-Arguments (D5). Grounded in Module 18 research notes (spec lines 1475–1489).
 */
import { FieldPath, FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { visibleTo, type CitationDetail } from "@/platform/library/citationView"
import type { CitationVerdict } from "@/services/d4-2/citationVerdict"
import {
  buildCounterPoints,
  buildCrossExamQuestions,
  buildMainPoints,
  buildRebuttalPoints,
  enforceGroundedArgumentPoints,
  exportArgumentDocument,
  mergePoints,
  noteGroundingContextFromCitations,
  softenPointsForRead,
  type ArgumentPoint,
  type NoteCitationRow,
  type NoteGroundingContext,
} from "@/services/d5-1/argumentDraft"
import { callP1 } from "@/functions/src/p1/gateway"
import { providerAllowedFor } from "@/platform/p1/providerPolicy"
import { adminDb } from "../admin"
import { decodeCursor, encodeCursor, parsePage } from "../d1/pagination"
import { HttpError } from "../http/errors"
import type { Caller } from "../p5/auth"
import { checkPermission } from "../p5/permission"
import { isKnownClassification, rankOf } from "../p5/classification"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { isClassification } from "@/platform/p1/types"
import { isSafeDocId, type Data, type FirmOperation } from "../p5/common"
import { activeCitationCorpus } from "./citationCorpus"
import { matterClassification, researchNoteMonotonicClassification } from "./researchOps"

const RESEARCH_NOTES = "research_notes"
const SETS = "argument_sets"
const SET_VERSIONS = "argument_set_versions"

const ARGUMENT_PURPOSE = "research"
const FAIL_CLOSED_LABEL: Classification = "privileged"

const notFound = () => new HttpError(404, "not_found")
const bad = () => new HttpError(400, "invalid_request")

function groundingBad(err: unknown): never {
  if (err instanceof Error && err.message.startsWith("grounding:")) throw bad()
  throw err
}

async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
  // me-mutant:R19-M09
  const decision = await checkPermission(caller, "research", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw notFound()
}

function withinClearance(classification: Classification, clearance: unknown): boolean {
  if (!isKnownClassification(classification)) return false
  if (!isKnownClassification(clearance as Classification)) return false
  return rankOf(clearance as Classification) >= rankOf(classification)
}

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
}

function parseNoteId(value: unknown): string {
  if (typeof value !== "string" || !isSafeDocId(value)) throw bad()
  return value
}

function parseSetId(value: unknown): string {
  if (typeof value !== "string" || !isSafeDocId(value)) throw bad()
  return value
}

function parseOptionalMatter(data: Data): string | null {
  if (data.matterId === undefined || data.matterId === null || data.matterId === "") return null
  if (typeof data.matterId !== "string" || !isSafeDocId(data.matterId)) throw bad()
  return data.matterId
}

function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (isClassification(label) && rankOf(label) > rankOf(best)) best = label
  }
  return best
}

async function argumentSetLabel(
  note: DocumentData,
  matterIds: readonly string[],
  prior: DocumentData | null
): Promise<{ classification: Classification; maxCitationClassification: Classification }> {
  const noteMono = await researchNoteMonotonicClassification(note, matterIds)
  const parts: Classification[] = [noteMono]
  if (prior !== null) {
    // me-mutant:R19-F5
    if (isKnownClassification(prior.classification)) parts.push(prior.classification)
    if (isClassification(prior.maxCitationClassification)) parts.push(prior.maxCitationClassification)
  }
  const label = maxClassification(...parts)
  return { classification: label, maxCitationClassification: label }
}

function assertArgumentSetStoredLabels(row: DocumentData): void {
  // me-mutant:R19-M44
  if (!isKnownClassification(row.classification)) throw notFound()
  if (!isClassification(row.maxCitationClassification)) throw notFound()
}

function effectiveDocClassification(data: DocumentData): Classification {
  if (!isKnownClassification(data.classification)) return FAIL_CLOSED_LABEL
  if (!isClassification(data.maxCitationClassification)) return FAIL_CLOSED_LABEL
  return maxClassification(data.classification, data.maxCitationClassification)
}

function effectiveSetClassification(data: DocumentData): Classification {
  return effectiveDocClassification(data)
}

function noteEffectiveClassification(note: DocumentData): Classification {
  const parts: Classification[] = []
  if (isClassification(note.classification)) parts.push(note.classification)
  if (isClassification(note.maxCitationClassification)) parts.push(note.maxCitationClassification)
  if (parts.length === 0) return FAIL_CLOSED_LABEL
  return maxClassification(...parts)
}

function canSeeNote(caller: Caller, note: DocumentData): boolean {
  if (note.firmId !== caller.firmId) return false
  // me-mutant:R19-M13
  if (!withinClearance(noteEffectiveClassification(note), caller.clearanceLevel)) return false
  if (caller.role === "partner") return true
  const matterIds: unknown = note.matterIds
  if (!Array.isArray(matterIds) || matterIds.length === 0) return note.createdBy === caller.uid
  // me-mutant:R19-M14 (matter membership is enforced in visibleNote / assertCanSeeSet — not here)
  return true
}

async function visibleNote(caller: Caller, note: DocumentData): Promise<boolean> {
  if (!canSeeNote(caller, note)) return false
  if (caller.role === "partner") return true
  const matterIds = Array.isArray(note.matterIds) ? note.matterIds.filter((id): id is string => typeof id === "string") : []
  if (matterIds.length === 0) return note.createdBy === caller.uid
  // me-mutant:R19-M12V
  for (const matterId of matterIds) {
    if ((await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()).exists) return true
  }
  return false
}

async function loadNote(caller: Caller, noteId: string): Promise<DocumentData> {
  const snap = await adminDb().collection(RESEARCH_NOTES).doc(noteId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId) throw notFound()
  if (!(await visibleNote(caller, row))) throw notFound()
  return row
}

function treatmentOf(row: unknown): CitationVerdict {
  if (row === null || typeof row !== "object") return "VERIFIED"
  const t = (row as { treatment?: unknown }).treatment
  if (t === "VERIFIED" || t === "UNVERIFIED" || t === "OVERRULED") return t
  return "VERIFIED"
}

function labelFromStoredRow(row: object): Classification | null {
  const direct = (row as { classification?: unknown }).classification
  return isClassification(direct) ? direct : null
}

async function combinedCitationLabel(
  corpusId: string,
  row: object,
  detail: CitationDetail | null
): Promise<Classification> {
  const stored = labelFromStoredRow(row)
  const live =
    detail !== null && isClassification(detail.classification) ? detail.classification : FAIL_CLOSED_LABEL
  const parts: Classification[] = [live]
  if (stored !== null) parts.push(stored)
  // me-mutant:R19-F4
  return maxClassification(...parts)
}

async function assertPointsClearance(caller: Caller, points: readonly ArgumentPoint[]): Promise<void> {
  // me-mutant:R19-M34
  for (const point of points) {
    for (const auth of point.authorities) {
      const detail = await activeCitationCorpus().get({ id: auth.corpusId })
      if (detail === null) throw notFound()
      const label =
        isClassification(detail.classification) ? detail.classification : FAIL_CLOSED_LABEL
      if (!withinClearance(label, caller.clearanceLevel)) throw notFound()
    }
  }
}

function noteGroundingFromNote(note: DocumentData): NoteGroundingContext {
  const rows = Array.isArray(note.citationsInForce) ? note.citationsInForce : []
  const proposition = typeof note.proposition === "string" ? note.proposition : ""
  return noteGroundingContextFromCitations(
    rows.filter((r): r is { corpusId?: string; citation?: string | null; locator?: string | null } => r !== null && typeof r === "object"),
    { proposition }
  )
}

function applyGrounding(points: ArgumentPoint[], ctx: NoteGroundingContext): ArgumentPoint[] {
  try {
    return enforceGroundedArgumentPoints(points, ctx)
  } catch (err) {
    groundingBad(err)
  }
}

function recordMatters(matterIds: readonly string[]): void {
  for (const matterId of matterIds.slice(0, 3)) recordOperationMatter(matterId)
}

function matterIdsFromNote(note: DocumentData, extraMatterId: string | null): string[] {
  let matterIds = Array.isArray(note.matterIds) ? note.matterIds.filter((m): m is string => typeof m === "string") : []
  if (extraMatterId !== null && !matterIds.includes(extraMatterId)) matterIds = [...matterIds, extraMatterId]
  // me-mutant:R19-M40
  if (matterIds.length > 3) throw bad()
  return matterIds
}

async function citationsForCaller(caller: Caller, note: DocumentData): Promise<NoteCitationRow[]> {
  const list = Array.isArray(note.citationsInForce) ? note.citationsInForce : []
  const out: NoteCitationRow[] = []
  for (const row of list) {
    if (row === null || typeof row !== "object") continue
    const corpusId = (row as { corpusId?: unknown }).corpusId
    if (typeof corpusId !== "string" || !isSafeDocId(corpusId)) continue
    const detail = await activeCitationCorpus().get({ id: corpusId })
    const combined = await combinedCitationLabel(corpusId, row, detail)
    if (!visibleTo(caller.clearanceLevel, combined)) continue
    const treatment = treatmentOf(row)
    const treatmentAlert = Boolean((row as { treatmentAlert?: unknown }).treatmentAlert)
    let ratioLine: string | null = null
    if (detail !== null && visibleTo(caller.clearanceLevel, combined)) ratioLine = ratioFromDetail(detail)
    out.push({
      corpusId,
      citation: typeof (row as { citation?: unknown }).citation === "string" ? (row as { citation: string }).citation : detail?.citation ?? null,
      locator: typeof (row as { locator?: unknown }).locator === "string" ? (row as { locator: string }).locator : corpusId,
      treatment,
      treatmentAlert,
      ratioLine,
    })
  }
  return out
}

function ratioFromDetail(detail: CitationDetail): string | null {
  const summary = typeof detail.summary === "string" ? detail.summary.trim() : ""
  if (summary !== "") return summary.slice(0, 480)
  const head = typeof detail.headnotes === "string" ? detail.headnotes.trim() : ""
  if (head !== "") return head.slice(0, 480)
  return null
}

function parsePoints(raw: unknown): ArgumentPoint[] {
  if (!Array.isArray(raw)) return []
  const out: ArgumentPoint[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") continue
    const p = row as Partial<ArgumentPoint>
    if (typeof p.pointId !== "string" || typeof p.heading !== "string" || typeof p.body !== "string") continue
    out.push({
      pointId: p.pointId,
      kind: p.kind === "counter" || p.kind === "rebuttal" || p.kind === "cross_exam" ? p.kind : "main",
      heading: p.heading,
      body: p.body,
      statutoryBasis: typeof p.statutoryBasis === "string" ? p.statutoryBasis : null,
      authorities: Array.isArray(p.authorities) ? (p.authorities as ArgumentPoint["authorities"]) : [],
      anticipatedJudicialResponse: typeof p.anticipatedJudicialResponse === "string" ? p.anticipatedJudicialResponse : null,
      status: p.status === "accepted" || p.status === "edited" || p.status === "rejected" ? p.status : "suggested",
      requiresVerification: Boolean(p.requiresVerification),
      linkedPointId: typeof p.linkedPointId === "string" ? p.linkedPointId : null,
    })
  }
  return out
}

function setView(id: string, data: DocumentData, points?: ArgumentPoint[]) {
  return {
    setId: id,
    noteId: typeof data.noteId === "string" ? data.noteId : "",
    matterIds: Array.isArray(data.matterIds) ? data.matterIds.filter((m): m is string => typeof m === "string") : [],
    proposition: typeof data.proposition === "string" ? data.proposition : "",
    classification: effectiveSetClassification(data),
    generationMode: data.generationMode === "provider" ? "provider" : "deterministic",
    currentVersion: typeof data.currentVersion === "number" ? data.currentVersion : 1,
    points: points ?? parsePoints(data.points),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    updatedAt: iso(data.updatedAt),
    createdAt: iso(data.createdAt),
  }
}

async function assertCanSeeSet(caller: Caller, data: DocumentData): Promise<void> {
  if (data.firmId !== caller.firmId) throw notFound()
  assertArgumentSetStoredLabels(data)
  // me-mutant:R19-F1
  // me-mutant:R19-M11
  if (!withinClearance(effectiveSetClassification(data), caller.clearanceLevel)) throw notFound()
  if (caller.role === "partner") return
  const matterIds = Array.isArray(data.matterIds) ? data.matterIds.filter((m): m is string => typeof m === "string") : []
  if (matterIds.length === 0 && data.createdBy === caller.uid) return
  // me-mutant:R19-M12
  for (const matterId of matterIds) {
    if ((await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()).exists) return
  }
  // me-mutant:R19-M12b
  throw notFound()
}

async function writeVersion(
  tx: Transaction,
  setId: string,
  version: number,
  caller: Caller,
  labels: { classification: Classification; maxCitationClassification: Classification },
  changedFields: string[],
  snapshot: { proposition: string; points: ArgumentPoint[] }
): Promise<void> {
  tx.set(adminDb().collection(SET_VERSIONS).doc(`${setId}_${version}`), {
    firmId: caller.firmId,
    setId,
    version,
    author: caller.uid,
    changedFields,
    // me-mutant:R19-M23
    classification: labels.classification,
    maxCitationClassification: labels.maxCitationClassification,
    proposition: snapshot.proposition,
    points: snapshot.points,
    createdAt: FieldValue.serverTimestamp(),
  })
}

async function deterministicOrProviderSynopsis(
  caller: Caller,
  matterId: string | null,
  classification: Classification,
  proposition: string,
  citations: readonly NoteCitationRow[]
): Promise<{ mode: "deterministic" | "provider"; p1SynopsisDiscarded?: boolean }> {
  const policy = providerAllowedFor("ai-gateway", classification)
  if (!policy.allowed) return { mode: "deterministic" }
  const maskedLines = citations.map((c) => `${c.corpusId}|${c.locator}|${c.treatment}`)
  try {
    const result = await callP1({
      firmId: caller.firmId,
      actorId: caller.uid,
      matterId,
      jobId: null,
      taskType: "committee",
      classification,
      body: `Summarise argument themes only. Allowed corpus ids: ${maskedLines.join("; ")}. Proposition: ${proposition.slice(0, 200)}`,
      purpose: ARGUMENT_PURPOSE,
    })
    if (result.outcome === "ok") {
      // callP1 may bill this path; synopsis text is discarded when empty or whitespace-only.
      if (typeof result.text === "string" && result.text.trim() !== "") return { mode: "provider" }
      return { mode: "deterministic", p1SynopsisDiscarded: true }
    }
  } catch {
    // fall through
  }
  return { mode: "deterministic" }
}

async function createOrUpdateSet(
  caller: Caller,
  audit: Parameters<FirmOperation["run"]>[2],
  opts: {
    noteId: string
    matterId: string | null
    setId: string | null
    merge: (existing: ArgumentPoint[], proposition: string, citations: NoteCitationRow[]) => ArgumentPoint[]
  }
): Promise<{
  setId: string
  points: ArgumentPoint[]
  matterId: string | null
  matterIds: string[]
  classification: Classification
  generationMode: "deterministic" | "provider"
}> {
  const note = await loadNote(caller, opts.noteId)
  const proposition = typeof note.proposition === "string" ? note.proposition : ""
  const citations = await citationsForCaller(caller, note)
  const matterIds = matterIdsFromNote(note, opts.matterId)
  recordMatters(matterIds)
  if (opts.matterId !== null) await matterClassification(caller, opts.matterId)
  const groundingCtx = noteGroundingFromNote(note)
  const ref = opts.setId ? adminDb().collection(SETS).doc(opts.setId) : adminDb().collection(SETS).doc()
  audit.target = `${SETS}/${ref.id}`

  const existingSnap = await ref.get()
  const prior = existingSnap.exists ? existingSnap.data()! : null
  if (prior !== null) {
    if (prior.firmId !== caller.firmId || prior.noteId !== opts.noteId) throw notFound()
    await assertCanSeeSet(caller, prior)
  }
  let labels = await argumentSetLabel(note, matterIds, prior)
  const synopsis = await deterministicOrProviderSynopsis(
    caller,
    opts.matterId,
    labels.classification,
    proposition,
    citations
  )
  const generationMode = synopsis.mode
  const stageReason = synopsis.p1SynopsisDiscarded ? "ok_p1_synopsis_discarded" : "ok"
  audit.classification = labels.classification

  let points: ArgumentPoint[] = []
  let version = 1
  await adminDb().runTransaction(async (tx) => {
    const existing = await tx.get(ref)
    if (existing.exists) {
      const priorRow = existing.data()!
      if (priorRow.firmId !== caller.firmId || priorRow.noteId !== opts.noteId) throw notFound()
      labels = await argumentSetLabel(note, matterIds, priorRow)
      version = (typeof priorRow.currentVersion === "number" ? priorRow.currentVersion : 1) + 1
      const merged = applyGrounding(opts.merge(parsePoints(priorRow.points), proposition, citations), groundingCtx)
      points = merged
      tx.set(
        ref,
        {
          classification: labels.classification,
          maxCitationClassification: labels.maxCitationClassification,
          points: merged,
          generationMode,
          currentVersion: version,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
      await writeVersion(tx, ref.id, version, caller, labels, ["points"], { proposition, points: merged })
      await audit.stage(tx, "allow", stageReason)
    } else {
      labels = await argumentSetLabel(note, matterIds, null)
      points = applyGrounding(opts.merge([], proposition, citations), groundingCtx)
      const row = {
        firmId: caller.firmId,
        noteId: opts.noteId,
        matterIds,
        proposition,
        classification: labels.classification,
        maxCitationClassification: labels.maxCitationClassification,
        generationMode,
        points,
        currentVersion: 1,
        createdBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }
      tx.create(ref, row)
      await writeVersion(tx, ref.id, 1, caller, labels, ["points"], { proposition, points })
      await audit.stage(tx, "allow", stageReason)
    }
  })
  audit.committed()
  return {
    setId: ref.id,
    points,
    matterId: opts.matterId,
    matterIds,
    classification: labels.classification,
    generationMode,
  }
}

export const generateArgumentsOp: FirmOperation<{ setId: string; classification: Classification; generationMode: string; pointCount: number }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller, operation }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    await requireResearch(caller, matterId ?? undefined)
    const noteId = parseNoteId(data.noteId)
    const setId =
      data.setId === undefined || data.setId === null
        ? typeof operation?.docId === "string"
          ? operation.docId
          : null
        : parseSetId(data.setId)
    const result = await createOrUpdateSet(caller, audit, {
      noteId,
      matterId,
      setId,
      merge: (_existing, proposition, citations) => buildMainPoints(proposition, citations),
    })
    return {
      setId: result.setId,
      matterId: result.matterId,
      matterIds: result.matterIds,
      classification: result.classification,
      generationMode: result.generationMode,
      pointCount: result.points.length,
    }
  },
}

export const generateCounterOp: FirmOperation<{ setId: string; classification: Classification; pointCount: number }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller, operation }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    await requireResearch(caller, matterId ?? undefined)
    const noteId = parseNoteId(data.noteId)
    const setId =
      data.setId === undefined || data.setId === null
        ? typeof operation?.docId === "string"
          ? operation.docId
          : null
        : parseSetId(data.setId)
    const result = await createOrUpdateSet(caller, audit, {
      noteId,
      matterId,
      setId,
      merge: (existing, proposition, citations) => {
        const mains = existing.length > 0 ? existing.filter((p) => p.kind === "main") : buildMainPoints(proposition, citations)
        const counters = buildCounterPoints(proposition, mains)
        const cross = buildCrossExamQuestions(mains)
        return mergePoints(mergePoints(mains, existing.filter((p) => p.kind !== "main")), mergePoints(counters, cross))
      },
    })
    return {
      setId: result.setId,
      matterId: result.matterId,
      matterIds: result.matterIds,
      classification: result.classification,
      pointCount: result.points.length,
    }
  },
}

export const generateRebuttalOp: FirmOperation<{ setId: string; classification: Classification; pointCount: number }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    await requireResearch(caller, matterId ?? undefined)
    const noteId = parseNoteId(data.noteId)
    const setId = parseSetId(data.setId ?? data.argumentSetId)
    const result = await createOrUpdateSet(caller, audit, {
      noteId,
      matterId,
      setId,
      merge: (existing, _proposition, _citations) => {
        const counters = existing.filter((p) => p.kind === "counter")
        const rebuttals = buildRebuttalPoints(counters)
        return mergePoints(existing, rebuttals)
      },
    })
    return {
      setId: result.setId,
      matterId: result.matterId,
      matterIds: result.matterIds,
      classification: result.classification,
      pointCount: result.points.length,
    }
  },
}

export const getArgumentSetOp: FirmOperation<{ set: ReturnType<typeof setView> }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const setId = parseSetId(data.setId)
    const snap = await adminDb().collection(SETS).doc(setId).get()
    const row = snap.data()
    if (!row) throw notFound()
    await assertCanSeeSet(caller, row)
    if (parseOptionalMatter(data) !== null) {
      const mid = parseOptionalMatter(data)!
      const mids = Array.isArray(row.matterIds) ? row.matterIds : []
      if (!mids.includes(mid)) throw notFound()
      await matterClassification(caller, mid)
    }
    const noteId = parseNoteId(data.noteId ?? row.noteId)
    // me-mutant:R19-M15
    if (row.noteId !== noteId) throw notFound()
    const note = await loadNote(caller, noteId)
    const ctx = noteGroundingFromNote(note)
    // me-mutant:R19-M41
    const points = softenPointsForRead(parsePoints(row.points), ctx)
    await assertPointsClearance(caller, points)
    await audit.allow()
    return { set: setView(setId, row, points) }
  },
}

export const listArgumentSetsOp: FirmOperation<{ items: ReturnType<typeof setView>[]; nextCursor: string | null }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const { limit, cursor } = parsePage(data)
    const after = cursor === null ? null : decodeCursor(cursor)
    let q = adminDb()
      .collection(SETS)
      .where("firmId", "==", caller.firmId)
      .orderBy("updatedAt", "desc")
      .orderBy(FieldPath.documentId(), "desc")
    const noteFilter = typeof data.noteId === "string" && isSafeDocId(data.noteId) ? data.noteId : null
    if (after) q = q.startAfter(Timestamp.fromDate(new Date(after.sortKey)), after.id)
    const snap = await q.limit(limit + 1).get()
    const docs = snap.docs.slice(0, limit)
    const items = []
    for (const doc of docs) {
      const row = doc.data()
      if (noteFilter !== null && row.noteId !== noteFilter) continue
      try {
        await assertCanSeeSet(caller, row)
        const noteId = typeof row.noteId === "string" ? row.noteId : ""
        if (noteId === "" || !isSafeDocId(noteId)) throw notFound()
        const note = await loadNote(caller, noteId)
        const ctx = noteGroundingFromNote(note)
        const points = softenPointsForRead(parsePoints(row.points), ctx)
        await assertPointsClearance(caller, points)
        items.push(setView(doc.id, row, points))
      } catch {
        // hidden sets are omitted, not leaked
      }
    }
    const last = docs.at(-1)
    const next =
      snap.size > limit && last
        ? encodeCursor((last.data().updatedAt as Timestamp).toDate().toISOString(), last.id)
        : null
    await audit.allow()
    return { items, nextCursor: next }
  },
}

export const exportArgumentSetOp: FirmOperation<{ format: string; text: string }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const setId = parseSetId(data.setId)
    const ref = adminDb().collection(SETS).doc(setId)
    audit.target = `${SETS}/${setId}`
    let exported: ReturnType<typeof exportArgumentDocument>
    let matterIds: string[] = []
    let label: Classification = "confidential"
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      const row = snap.data()
      if (!row) throw notFound()
      await assertCanSeeSet(caller, row)
      const note = await loadNote(caller, typeof row.noteId === "string" ? row.noteId : "")
      const points = applyGrounding(parsePoints(row.points), noteGroundingFromNote(note))
      // me-mutant:R19-F6
      await assertPointsClearance(caller, points)
      label = effectiveSetClassification(row)
      audit.classification = label
      matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string") : []
      exported = exportArgumentDocument(typeof row.proposition === "string" ? row.proposition : "", points)
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { ...exported!, setId, matterIds, classification: label }
  },
}

export const updateArgumentPointOp: FirmOperation<{ set: ReturnType<typeof setView> }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const setId = parseSetId(data.setId)
    const pointId = typeof data.pointId === "string" ? data.pointId : ""
    if (pointId === "") throw bad()
    const action = data.action
    if (action !== "accept" && action !== "reject" && action !== "edit") throw bad()
    const ref = adminDb().collection(SETS).doc(setId)
    const snap = await ref.get()
    const row = snap.data()
    if (!row) throw notFound()
    // me-mutant:R19-M18
    await assertCanSeeSet(caller, row)
    const note = await loadNote(caller, typeof row.noteId === "string" ? row.noteId : "")
    const groundingCtx = noteGroundingFromNote(note)
    const matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string") : []
    recordMatters(matterIds)
    const priorLabel = effectiveSetClassification(row)
    audit.target = `${SETS}/${setId}`
    const points = parsePoints(row.points)
    const idx = points.findIndex((p) => p.pointId === pointId)
    if (idx < 0) throw notFound()
    const next = [...points]
    const target = { ...next[idx]! }
    if (action === "accept") target.status = "accepted"
    else if (action === "reject") target.status = "rejected"
    else {
      target.status = "edited"
      if (typeof data.heading === "string" && data.heading.trim() !== "") target.heading = data.heading.trim()
      if (typeof data.body === "string" && data.body.trim() !== "") target.body = data.body.trim()
    }
    next[idx] = target
    const nextGrounded = applyGrounding(next, groundingCtx)
    // me-mutant:R19-M36
    await assertPointsClearance(caller, nextGrounded)
    let labels = await argumentSetLabel(note, matterIds, row)
    labels = {
      classification: maxClassification(labels.classification, priorLabel),
      maxCitationClassification: maxClassification(labels.maxCitationClassification, priorLabel),
    }
    audit.classification = labels.classification
    const version = (typeof row.currentVersion === "number" ? row.currentVersion : 1) + 1
    await adminDb().runTransaction(async (tx) => {
      await writeVersion(tx, setId, version, caller, labels, ["points"], {
        proposition: typeof row.proposition === "string" ? row.proposition : "",
        points: nextGrounded,
      })
      await audit.stage(tx, "allow", "ok")
      tx.set(
        ref,
        {
          points: nextGrounded,
          currentVersion: version,
          classification: labels.classification,
          maxCitationClassification: labels.maxCitationClassification,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
    })
    audit.committed()
    const saved = (await ref.get()).data()!
    const ctxRead = noteGroundingFromNote(note)
    const displayPoints = softenPointsForRead(parsePoints(saved.points), ctxRead)
    return {
      matterIds,
      classification: labels.classification,
      set: setView(setId, saved, displayPoints),
    }
  },
}

export const listArgumentSetVersionsOp: FirmOperation<{ items: Array<Record<string, unknown>> }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const setId = parseSetId(data.setId)
    const parentSnap = await adminDb().collection(SETS).doc(setId).get()
    const row = parentSnap.data()
    // me-mutant:R19-M30
    if (!parentSnap.exists || !row) throw notFound()
    await assertCanSeeSet(caller, row)
    const snap = await adminDb().collection(SET_VERSIONS).where("setId", "==", setId).orderBy("version", "asc").get()
    const items = []
    for (const doc of snap.docs) {
      const v = doc.data()
      assertArgumentSetStoredLabels(v)
      const effective = effectiveDocClassification(v)
      // me-mutant:R19-F7
      if (!withinClearance(effective, caller.clearanceLevel)) throw notFound()
      await assertPointsClearance(caller, parsePoints(v.points))
      items.push({
        version: v.version,
        author: v.author,
        changedFields: v.changedFields,
        classification: v.classification,
        createdAt: iso(v.createdAt),
      })
    }
    await audit.allow()
    return { items }
  },
}