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
  exportArgumentDocument,
  mergePoints,
  type ArgumentPoint,
  type NoteCitationRow,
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

const notFound = () => new HttpError(404, "not_found")
const bad = () => new HttpError(400, "invalid_request")

async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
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
    if (isKnownClassification(prior.classification)) parts.push(prior.classification)
    if (isClassification(prior.maxCitationClassification)) parts.push(prior.maxCitationClassification)
  }
  const label = maxClassification(...parts)
  return { classification: label, maxCitationClassification: label }
}

function effectiveSetClassification(data: DocumentData): Classification {
  const parts: Classification[] = []
  if (isKnownClassification(data.classification)) parts.push(data.classification)
  if (isClassification(data.maxCitationClassification)) parts.push(data.maxCitationClassification)
  return parts.length === 0 ? "confidential" : maxClassification(...parts)
}

function canSeeNote(caller: Caller, note: DocumentData): boolean {
  if (note.firmId !== caller.firmId) return false
  if (!withinClearance(note.classification as Classification, caller.clearanceLevel)) return false
  if (caller.role === "partner") return true
  const matterIds: unknown = note.matterIds
  if (!Array.isArray(matterIds) || matterIds.length === 0) return note.createdBy === caller.uid
  return true
}

async function visibleNote(caller: Caller, note: DocumentData): Promise<boolean> {
  if (!canSeeNote(caller, note)) return false
  if (caller.role === "partner") return true
  const matterIds = Array.isArray(note.matterIds) ? note.matterIds.filter((id): id is string => typeof id === "string") : []
  if (matterIds.length === 0) return note.createdBy === caller.uid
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

async function citationsForCaller(caller: Caller, note: DocumentData): Promise<NoteCitationRow[]> {
  const list = Array.isArray(note.citationsInForce) ? note.citationsInForce : []
  const out: NoteCitationRow[] = []
  for (const row of list) {
    if (row === null || typeof row !== "object") continue
    const corpusId = (row as { corpusId?: unknown }).corpusId
    if (typeof corpusId !== "string" || !isSafeDocId(corpusId)) continue
    const storedClass = (row as { classification?: unknown }).classification
    const effective =
      isClassification(storedClass) && visibleTo(caller.clearanceLevel, storedClass)
        ? storedClass
        : await (async () => {
            const detail = await activeCitationCorpus().get({ id: corpusId })
            if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) return null
            return detail.classification
          })()
    if (effective === null) continue
    const treatment = treatmentOf(row)
    const treatmentAlert = Boolean((row as { treatmentAlert?: unknown }).treatmentAlert)
    let ratioLine: string | null = null
    const detail = await activeCitationCorpus().get({ id: corpusId })
    if (detail !== null) ratioLine = ratioFromDetail(detail)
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

function setView(id: string, data: DocumentData) {
  return {
    setId: id,
    noteId: typeof data.noteId === "string" ? data.noteId : "",
    matterIds: Array.isArray(data.matterIds) ? data.matterIds.filter((m): m is string => typeof m === "string") : [],
    proposition: typeof data.proposition === "string" ? data.proposition : "",
    classification: data.classification as Classification,
    generationMode: data.generationMode === "provider" ? "provider" : "deterministic",
    currentVersion: typeof data.currentVersion === "number" ? data.currentVersion : 1,
    points: parsePoints(data.points),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    updatedAt: iso(data.updatedAt),
    createdAt: iso(data.createdAt),
  }
}

async function assertCanSeeSet(caller: Caller, data: DocumentData): Promise<void> {
  if (data.firmId !== caller.firmId) throw notFound()
  if (!withinClearance(effectiveSetClassification(data), caller.clearanceLevel)) throw notFound()
  if (caller.role === "partner") return
  const matterIds = Array.isArray(data.matterIds) ? data.matterIds.filter((m): m is string => typeof m === "string") : []
  if (matterIds.length === 0 && data.createdBy === caller.uid) return
  for (const matterId of matterIds) {
    if ((await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()).exists) return
  }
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
): Promise<"deterministic" | "provider"> {
  const policy = providerAllowedFor("ai-gateway", classification)
  if (!policy.allowed) return "deterministic"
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
    if (result.outcome === "ok" && typeof result.text === "string" && result.text.trim() !== "") return "provider"
  } catch {
    // fall through
  }
  return "deterministic"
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
  const matterIds = Array.isArray(note.matterIds) ? note.matterIds.filter((m): m is string => typeof m === "string") : []
  if (opts.matterId !== null && !matterIds.includes(opts.matterId)) matterIds.push(opts.matterId)
  if (opts.matterId !== null) {
    await matterClassification(caller, opts.matterId)
    recordOperationMatter(opts.matterId)
  }
  const ref = opts.setId ? adminDb().collection(SETS).doc(opts.setId) : adminDb().collection(SETS).doc()
  audit.target = `${SETS}/${ref.id}`

  let points: ArgumentPoint[] = []
  let version = 1
  let labels: { classification: Classification; maxCitationClassification: Classification } = {
    classification: "confidential",
    maxCitationClassification: "confidential",
  }
  let generationMode: "deterministic" | "provider" = "deterministic"
  await adminDb().runTransaction(async (tx) => {
    const existing = await tx.get(ref)
    if (existing.exists) {
      const prior = existing.data()!
      if (prior.firmId !== caller.firmId || prior.noteId !== opts.noteId) throw notFound()
      await assertCanSeeSet(caller, prior)
      labels = await argumentSetLabel(note, matterIds, prior)
      audit.classification = labels.classification
      generationMode = await deterministicOrProviderSynopsis(
        caller,
        opts.matterId,
        labels.classification,
        proposition,
        citations
      )
      version = (typeof prior.currentVersion === "number" ? prior.currentVersion : 1) + 1
      const merged = opts.merge(parsePoints(prior.points), proposition, citations)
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
      await audit.stage(tx, "allow", "ok")
    } else {
      labels = await argumentSetLabel(note, matterIds, null)
      audit.classification = labels.classification
      generationMode = await deterministicOrProviderSynopsis(
        caller,
        opts.matterId,
        labels.classification,
        proposition,
        citations
      )
      points = opts.merge([], proposition, citations)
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
      await audit.stage(tx, "allow", "ok")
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
    if (row.noteId !== noteId) throw notFound()
    await audit.allow()
    return { set: setView(setId, row) }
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
        items.push(setView(doc.id, row))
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
    const snap = await adminDb().collection(SETS).doc(setId).get()
    const row = snap.data()
    if (!row) throw notFound()
    await assertCanSeeSet(caller, row)
    const label = effectiveSetClassification(row)
    audit.classification = label
    const matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string") : []
    const exported = exportArgumentDocument(typeof row.proposition === "string" ? row.proposition : "", parsePoints(row.points))
    await audit.allow()
    return { ...exported, setId, matterIds, classification: label }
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
    await assertCanSeeSet(caller, row)
    const label = effectiveSetClassification(row)
    audit.classification = label
    const labels = {
      classification: isKnownClassification(row.classification) ? row.classification : label,
      maxCitationClassification: isClassification(row.maxCitationClassification) ? row.maxCitationClassification : label,
    }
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
    const version = (typeof row.currentVersion === "number" ? row.currentVersion : 1) + 1
    await adminDb().runTransaction(async (tx) => {
      await writeVersion(tx, setId, version, caller, labels, ["points"], {
        proposition: typeof row.proposition === "string" ? row.proposition : "",
        points: next,
      })
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, { points: next, currentVersion: version, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    })
    audit.committed()
    const saved = (await ref.get()).data()!
    return { set: setView(setId, saved) }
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
    const row = (await adminDb().collection(SETS).doc(setId).get()).data()
    if (!row) throw notFound()
    await assertCanSeeSet(caller, row)
    const snap = await adminDb().collection(SET_VERSIONS).where("setId", "==", setId).orderBy("version", "asc").get()
    const items = snap.docs.map((doc) => {
      const v = doc.data()
      return {
        version: v.version,
        author: v.author,
        changedFields: v.changedFields,
        classification: v.classification,
        createdAt: iso(v.createdAt),
      }
    })
    await audit.allow()
    return { items }
  },
}