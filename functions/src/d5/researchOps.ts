/**
 * Module 18 Living Research Engine (D5-1) web routes: blended case-law search, sessions, notes (L19).
 * P5.checkPermission("research") then D5-1; ranking is services/d5-1/research.ts only.
 */
import {
  FieldPath,
  FieldValue,
  Timestamp,
  type DocumentData,
  type Transaction,
} from "firebase-admin/firestore"
import { SpineStore } from "@/platform/spine/store"
import { isClassification, type Classification } from "@/platform/p1/types"
import { visibleTo, type CitationDetail } from "@/platform/library/citationView"
import { PublicError } from "@/platform/http/publicError"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import {
  RESEARCH_DEFAULT_K,
  RESEARCH_MAX_K,
  RESEARCH_QUERY_MAX_CHARS,
  searchResearch,
  type ResearchHit,
  type ResearchResult,
  type ResearchSource,
} from "@/services/d5-1/research"
import { activeResearchSource } from "@/services/d5-1/researchCorpus"
import type { CitationVerdict } from "@/services/d4-2/citationVerdict"
import { adminDb } from "../admin"
import { decodeCursor, encodeCursor, parsePage } from "../d1/pagination"
import { HttpError } from "../http/errors"
import type { Caller } from "../p5/auth"
import { checkPermission } from "../p5/permission"
import { isKnownClassification, rankOf } from "../p5/classification"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { isSafeDocId, type Data, type FirmOperation } from "../p5/common"
import { decide } from "@/platform/p5/permissionDecision"
import { activeCitationCorpus, type CitationCorpus } from "./citationCorpus"
import { searchStatutesOp } from "./ops"

const SESSIONS = "research_sessions"
const NOTES = "research_notes"
const NOTE_VERSIONS = "research_note_versions"
const SUBSCRIPTIONS = "research_subscriptions"

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_IN_FORCE = 12
const SESSION_MAX_ITEMS = 24
const PROPOSITION_MAX = 400
const MODE_SET = new Set(["cases", "law", "both"])

const badQuery = () => new HttpError(400, "invalid_query")
const notFound = () => new HttpError(404, "not_found")

let testResearchSource: ResearchSource | null = null

/** Test seam (production refuses). */
export function setResearchSourceForTests(source: ResearchSource | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setResearchSourceForTests is test-only")
  testResearchSource = source
}

export function resetResearchOpsForTests(): void {
  testResearchSource = null
}

async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
  const decision = await checkPermission(caller, "research", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw notFound()
}

function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (isClassification(label) && rankOf(label) > rankOf(best)) best = label
  }
  return best
}

async function corpusClassifications(caller: Caller, corpusIds: readonly string[]): Promise<Classification[]> {
  const out: Classification[] = []
  for (const corpusId of corpusIds) {
    if (!isSafeDocId(corpusId)) continue
    const detail = await useCitationCorpus((corpus) => corpus.get({ id: corpusId }))
    if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue
    out.push(detail.classification)
  }
  return out
}

async function corpusLabelUnchecked(corpusId: string): Promise<Classification | null> {
  if (!isSafeDocId(corpusId)) return null
  const detail = await useCitationCorpus((corpus) => corpus.get({ id: corpusId }))
  if (detail === null || !isClassification(detail.classification)) return null
  return detail.classification
}

function labelFromStoredCitationRow(row: unknown): Classification | null {
  if (row === null || typeof row !== "object") return null
  const direct = (row as { classification?: unknown }).classification
  if (isClassification(direct)) return direct
  return null
}

const FAIL_CLOSED_UNRESOLVED_ROW: Classification = "privileged"

function storedMaxCitationClassification(note: DocumentData): Classification | null {
  return isClassification(note.maxCitationClassification) ? note.maxCitationClassification : null
}

function monotonicMaxCitation(prior: Classification | null, computed: Classification): Classification {
  return prior === null ? computed : maxClassification(prior, computed)
}

function unresolvableRowLabel(priorNoteMax: Classification | null): Classification {
  const floor = priorNoteMax ?? FAIL_CLOSED_UNRESOLVED_ROW
  return maxClassification(floor, FAIL_CLOSED_UNRESOLVED_ROW)
}

async function rowClassificationContribution(
  row: unknown,
  priorNoteMax: Classification | null
): Promise<Classification | null> {
  if (row === null || typeof row !== "object") return null
  const stored = labelFromStoredCitationRow(row)
  if (stored !== null) return stored
  const corpusId = (row as { corpusId?: unknown }).corpusId
  if (typeof corpusId === "string" && isSafeDocId(corpusId)) {
    const live = await corpusLabelUnchecked(corpusId)
    if (live !== null) return live
    return unresolvableRowLabel(priorNoteMax)
  }
  return null
}

async function corpusIdClassificationContribution(
  corpusId: string,
  priorNoteMax: Classification | null
): Promise<Classification | null> {
  const live = await corpusLabelUnchecked(corpusId)
  if (live !== null) return live
  return unresolvableRowLabel(priorNoteMax)
}

/** Max label implied by stored rows (stored per-row label, else live corpus label). */
async function syncMaxCitationClassification(note: DocumentData): Promise<Classification> {
  const prior = storedMaxCitationClassification(note)
  const parts: Classification[] = []
  if (prior !== null) parts.push(prior)
  if (isClassification(note.classification)) parts.push(note.classification)
  for (const list of [note.citationsInForce, note.removed]) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      const contrib = await rowClassificationContribution(row, prior)
      if (contrib !== null) parts.push(contrib)
    }
  }
  if (parts.length === 0) {
    const fallback = isClassification(note.classification) ? note.classification : ("confidential" as Classification)
    return monotonicMaxCitation(prior, fallback)
  }
  return monotonicMaxCitation(prior, maxClassification(...parts))
}

async function labelForCitationRow(row: unknown, note: DocumentData): Promise<Classification | null> {
  const prior = storedMaxCitationClassification(note)
  return rowClassificationContribution(row, prior)
}

function citationCorpusIds(note: DocumentData): string[] {
  const ids = new Set<string>()
  for (const list of [note.citationsInForce, note.removed]) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      if (row === null || typeof row !== "object") continue
      const corpusId = (row as { corpusId?: unknown }).corpusId
      if (typeof corpusId === "string" && isSafeDocId(corpusId)) ids.add(corpusId)
    }
  }
  return [...ids]
}

/** Non-decreasing note label: current note, stored citation labels, live corpus labels, and matters. */
export async function researchNoteMonotonicClassification(
  note: DocumentData,
  matterIds: readonly string[],
  extraCorpusIds: readonly string[] = []
): Promise<Classification> {
  const parts: Classification[] = []
  if (isClassification(note.classification)) parts.push(note.classification)
  const priorMax = storedMaxCitationClassification(note)
  for (const list of [note.citationsInForce, note.removed]) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      const contrib = await rowClassificationContribution(row, priorMax)
      if (contrib !== null) parts.push(contrib)
    }
  }
  const corpusIds = new Set(citationCorpusIds(note))
  for (const id of extraCorpusIds) corpusIds.add(id)
  for (const corpusId of corpusIds) {
    const contrib = await corpusIdClassificationContribution(corpusId, priorMax)
    if (contrib !== null) parts.push(contrib)
  }
  if (matterIds.length > 0) {
    parts.push(await noteClassificationUnscoped(matterIds))
  } else if (parts.length === 0) {
    parts.push("confidential")
  }
  return maxClassification(...parts)
}

async function noteClassificationUnscoped(matterIds: readonly string[]): Promise<Classification> {
  let max: Classification = "confidential"
  for (const matterId of matterIds) {
    const snap = await adminDb().collection("matters").doc(matterId).get()
    const data = snap.data()
    if (data && isClassification(data.classification) && rankOf(data.classification) > rankOf(max)) {
      max = data.classification
    }
  }
  return max
}

function nextRunNoFromNote(note: DocumentData): number {
  let max = 0
  const log = Array.isArray(note.runLog) ? note.runLog : []
  for (const entry of log) {
    if (entry === null || typeof entry !== "object") continue
    const key = (entry as { key?: unknown }).key
    if (typeof key !== "string") continue
    const colon = key.lastIndexOf(":")
    if (colon < 0) continue
    const n = Number(key.slice(colon + 1))
    if (Number.isInteger(n) && n >= 1 && n > max) max = n
  }
  return max + 1
}

async function effectiveClassification(
  caller: Caller,
  matterId: string | null,
  matterIdList: readonly string[],
  corpusIds: readonly string[]
): Promise<Classification> {
  const parts: Classification[] = []
  if (matterId !== null) {
    parts.push(await matterClassification(caller, matterId))
  } else if (matterIdList.length > 0) {
    parts.push(await noteClassification(caller, matterIdList))
  } else {
    parts.push("confidential")
  }
  parts.push(...(await corpusClassifications(caller, corpusIds)))
  return maxClassification(...parts)
}

function parseSessionCorpusIds(items: unknown): string[] {
  if (!Array.isArray(items)) return []
  const ids: string[] = []
  for (const row of items) {
    if (ids.length >= SESSION_MAX_ITEMS) break
    if (row === null || typeof row !== "object") continue
    const corpusId = (row as { corpusId?: unknown }).corpusId
    if (typeof corpusId !== "string" || !isSafeDocId(corpusId)) continue
    if (!ids.includes(corpusId)) ids.push(corpusId)
  }
  return ids
}

async function resolveSessionItems(caller: Caller, corpusIds: readonly string[]): Promise<ResearchSearchItem[]> {
  const items: ResearchSearchItem[] = []
  for (const corpusId of corpusIds) {
    const detail = await useCitationCorpus((corpus) => corpus.get({ id: corpusId }))
    if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue
    const treatment = (detail.treatment ?? "OK") as CitationVerdict
    items.push({
      corpusId,
      citation: detail.citation,
      title: detail.caseTitle ?? "",
      court: detail.court,
      decisionDate: detail.decisionDate,
      benchType: detail.benchType ?? "unknown",
      score: 0,
      treatment,
      treatmentAlert: treatmentAlert(treatment),
      locator: detail.citation ?? corpusId,
      classification: detail.classification,
      ratioLine: ratioLineFrom(detail),
    })
  }
  return items
}

function parseOptionalMatter(data: Data): string | null {
  if (data.matterId === undefined || data.matterId === null || data.matterId === "") return null
  if (typeof data.matterId !== "string" || !isSafeDocId(data.matterId)) throw badQuery()
  return data.matterId
}

function parseQueryText(value: unknown): string {
  if (typeof value !== "string") throw badQuery()
  const trimmed = value.trim().replace(/\s+/g, " ")
  if (trimmed.length === 0) throw badQuery()
  if ([...trimmed].length > RESEARCH_QUERY_MAX_CHARS) throw badQuery()
  return trimmed
}

function parseProposition(value: unknown): string {
  if (typeof value !== "string") throw badQuery()
  const trimmed = value.trim().replace(/\s+/g, " ")
  if (trimmed.length === 0) throw badQuery()
  if ([...trimmed].length > PROPOSITION_MAX) throw badQuery()
  return trimmed
}

function parseK(value: unknown): number {
  if (value === undefined) return RESEARCH_DEFAULT_K
  if (typeof value === "string" && /^[1-9]\d{0,1}$/.test(value)) {
    const n = Number(value)
    if (n >= 1 && n <= RESEARCH_MAX_K) return n
  }
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= RESEARCH_MAX_K) return value
  throw badQuery()
}

function parseMode(value: unknown): "cases" | "law" | "both" {
  if (value === undefined || value === "") return "cases"
  if (typeof value !== "string" || !MODE_SET.has(value)) throw badQuery()
  return value as "cases" | "law" | "both"
}

function parseAsAtDate(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string" || !ISO_DATE.test(value)) throw badQuery()
  return value
}

function parseNoteId(value: unknown): string {
  if (typeof value !== "string" || !isSafeDocId(value)) throw notFound()
  return value
}

function parseRunNo(value: unknown): number {
  if (value === undefined) return 1
  if (typeof value === "string" && /^[1-9]\d{0,5}$/.test(value)) return Number(value)
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999_999) return value
  throw badQuery()
}

function withinClearance(classification: Classification, clearance: unknown): boolean {
  return visibleTo(clearance, classification)
}

async function useCitationCorpus<T>(fn: (corpus: CitationCorpus) => Promise<T>): Promise<T> {
  try {
    return await fn(activeCitationCorpus())
  } catch (err) {
    if (err instanceof CorpusUnavailableError) throw new HttpError(503, "corpus_unavailable")
    throw err
  }
}

export type ResearchSearchItem = {
  corpusId: string
  citation: string | null
  title: string
  court: string | null
  decisionDate: string | null
  benchType: string
  score: number
  treatment: CitationVerdict
  treatmentAlert: boolean
  locator: string
  classification: Classification
  ratioLine: string | null
}

function locatorFor(detail: CitationDetail | null, hit: ResearchHit): string {
  if (hit.citation) return hit.citation
  if (detail?.citation) return detail.citation
  return hit.entityId
}

function ratioLineFrom(detail: CitationDetail | null): string | null {
  if (detail === null) return null
  const text = detail.summary ?? detail.headnotes
  if (typeof text !== "string" || text.trim() === "") return null
  const one = text.trim().split(/\n/)[0]?.trim() ?? ""
  return one.length > 0 ? one.slice(0, 280) : null
}

function treatmentAlert(treatment: CitationVerdict): boolean {
  return treatment === "OVERRULED" || treatment === "UNVERIFIED"
}

async function enrichHits(caller: Caller, result: ResearchResult): Promise<ResearchSearchItem[]> {
  const items: ResearchSearchItem[] = []
  for (const hit of result.items) {
    const detail = await useCitationCorpus((corpus) => corpus.get({ id: hit.entityId }))
    if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue
    items.push({
      corpusId: hit.entityId,
      citation: hit.citation,
      title: hit.title,
      court: detail.court,
      decisionDate: detail.decisionDate,
      benchType: hit.benchType,
      score: hit.score,
      treatment: hit.treatment,
      treatmentAlert: treatmentAlert(hit.treatment),
      locator: locatorFor(detail, hit),
      classification: detail.classification,
      ratioLine: ratioLineFrom(detail),
    })
  }
  return items
}

async function runCaseSearch(caller: Caller, text: string, k: number): Promise<ResearchSearchItem[]> {
  const store = new SpineStore()
  const source = testResearchSource ?? activeResearchSource(store)
  try {
    const found = await searchResearch(source, { text, k })
    return enrichHits(caller, found)
  } catch (err) {
    if (err instanceof PublicError) throw new HttpError(400, "invalid_query")
    if (err instanceof CorpusUnavailableError) throw new HttpError(503, "corpus_unavailable")
    throw err
  }
}

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
}

export async function matterClassification(caller: Caller, matterId: string): Promise<Classification> {
  const snap = await adminDb().collection("matters").doc(matterId).get()
  if (!snap.exists) throw notFound()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId) throw notFound()
  if (!isClassification(data.classification)) throw new HttpError(403, "permission_denied")
  recordOperationMatter(matterId)
  const member = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  const decision = decide(caller, "research", { firmId: caller.firmId, classification: data.classification }, member.exists)
  if (!decision.allow) throw notFound()
  if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  return data.classification
}

async function noteClassification(caller: Caller, matterIds: readonly string[]): Promise<Classification> {
  let max: Classification = "confidential"
  for (const matterId of matterIds) {
    const label = await matterClassification(caller, matterId)
    if (rankOf(label) > rankOf(max)) max = label
  }
  return max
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

async function assertCanSeeNote(caller: Caller, note: DocumentData): Promise<void> {
  if (!(await visibleNote(caller, note))) throw notFound()
}

type NoteCitation = {
  citationNo: number
  corpusId: string
  citation: string | null
  locator: string
  score: number
  treatment: CitationVerdict
  treatmentAlert: boolean
  classification?: Classification
}

async function filterCitationRowsForCaller(caller: Caller, list: unknown, note: DocumentData): Promise<unknown[]> {
  if (!Array.isArray(list)) return []
  const out: unknown[] = []
  for (const row of list) {
    const effective = await labelForCitationRow(row, note)
    if (effective === null) continue
    if (withinClearance(effective, caller.clearanceLevel)) out.push(row)
  }
  return out
}

async function noteViewForCaller(caller: Caller, id: string, data: DocumentData) {
  const view = noteView(id, data)
  return {
    ...view,
    citationsInForce: (await filterCitationRowsForCaller(caller, view.citationsInForce, data)) as NoteCitation[],
    removed: await filterCitationRowsForCaller(caller, view.removed, data),
  }
}

type ResearchNoteView = Awaited<ReturnType<typeof noteViewForCaller>>

function noteView(id: string, data: DocumentData) {
  const citations = Array.isArray(data.citationsInForce) ? data.citationsInForce : []
  const removed = Array.isArray(data.removed) ? data.removed : []
  return {
    noteId: id,
    proposition: typeof data.proposition === "string" ? data.proposition : "",
    area: typeof data.area === "string" ? data.area : null,
    forum: typeof data.forum === "string" ? data.forum : null,
    asAtDate: typeof data.asAtDate === "string" ? data.asAtDate : null,
    matterIds: Array.isArray(data.matterIds) ? data.matterIds.filter((m): m is string => typeof m === "string") : [],
    classification: data.classification as Classification,
    origin: data.origin === "asked" || data.origin === "noticed" || data.origin === "drafting" ? data.origin : "asked",
    status: data.status === "suggested" || data.status === "archived" ? data.status : "active",
    currentVersion: typeof data.currentVersion === "number" ? data.currentVersion : 1,
    citationsInForce: citations,
    removed,
    proposalsCount: Array.isArray(data.proposals) ? data.proposals.length : 0,
    alertsCount: Array.isArray(data.alerts) ? data.alerts.length : 0,
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    updatedAt: iso(data.updatedAt),
    createdAt: iso(data.createdAt),
    nextRunNo: nextRunNoFromNote(data),
  }
}

export const researchSearchOp: FirmOperation<{
  items: ResearchSearchItem[]
  k: number
  mode: string
  caseMode: ResearchResult["mode"] | null
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = parseOptionalMatter(data)
    if (matterId !== null) await matterClassification(caller, matterId)
    await requireResearch(caller, matterId ?? undefined)
    const text = parseQueryText(data.q ?? data.text)
    const k = parseK(data.k)
    const mode = parseMode(data.mode)
    audit.classification = matterId === null ? "confidential" : await matterClassification(caller, matterId)
    let items: ResearchSearchItem[] = []
    let caseMode: ResearchResult["mode"] | null = null
    if (mode === "cases" || mode === "both") {
      const store = new SpineStore()
      const source = testResearchSource ?? activeResearchSource(store)
      try {
        const found = await searchResearch(source, { text, k })
        caseMode = found.mode
        items = await enrichHits(caller, found)
      } catch (err) {
        if (err instanceof PublicError) throw new HttpError(400, "invalid_query")
        if (err instanceof CorpusUnavailableError) throw new HttpError(503, "corpus_unavailable")
        throw err
      }
    }
    await audit.allow()
    return { items, k, mode, caseMode }
  },
}

/** Reuses D5-2 statute library search (Module 22). As-at filtering is not applied on this list endpoint. */
export const researchSearchStatutesOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "statutes",
  run: async (ctx, data, audit) => searchStatutesOp.run(ctx, data, audit),
}

export const clarifyPropositionOp: FirmOperation<{
  reading: string
  proposition: string
  area: string | null
  forum: string | null
  asAtDate: string | null
  mode: "cases" | "law" | "both"
  classification: Classification
  matterId?: string
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    if (matterId !== null) recordOperationMatter(matterId)
    await requireResearch(caller, matterId ?? undefined)
    const text = parseQueryText(data.text ?? data.q)
    const mode = parseMode(data.mode)
    let asAtDate: string | null = parseAsAtDate(data.asAt)
    if (matterId !== null) {
      const matter = (await adminDb().collection("matters").doc(matterId).get()).data()
      if (matter && typeof matter.relevantLawDate === "string" && ISO_DATE.test(matter.relevantLawDate)) {
        asAtDate = matter.relevantLawDate
      }
    }
    const classification =
      matterId === null ? ("confidential" as Classification) : await matterClassification(caller, matterId)
    audit.classification = classification
    const proposition = text.endsWith("?") ? text : `${text.replace(/\.$/, "")}?`
    const out = {
      reading: proposition,
      proposition,
      area: typeof data.area === "string" && data.area.trim() !== "" ? data.area.trim() : null,
      forum: typeof data.forum === "string" && data.forum.trim() !== "" ? data.forum.trim() : null,
      asAtDate,
      mode,
      classification,
      ...(matterId === null ? {} : { matterId }),
    }
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return out
  },
}

export const saveResearchSessionOp: FirmOperation<{ sessionId: string }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller, operation }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    if (matterId !== null) recordOperationMatter(matterId)
    await requireResearch(caller, matterId ?? undefined)
    const query = parseQueryText(data.query ?? data.q)
    const mode = parseMode(data.mode)
    const corpusIds = parseSessionCorpusIds(data.items)
    const items = await resolveSessionItems(caller, corpusIds)
    const classification = await effectiveClassification(caller, matterId, [], corpusIds)
    audit.classification = classification
    const sessionDocId = operation?.docId ?? adminDb().collection(SESSIONS).doc().id
    const ref = adminDb().collection(SESSIONS).doc(sessionDocId)
    audit.target = `${SESSIONS}/${ref.id}`
    const row = {
      firmId: caller.firmId,
      matterId,
      query,
      mode,
      items: items.map((item) => ({
        corpusId: item.corpusId,
        citation: item.citation,
        locator: item.locator,
        classification: item.classification,
        treatment: item.treatment,
        score: item.score,
      })),
      classification,
      createdBy: caller.uid,
      createdAt: FieldValue.serverTimestamp(),
    }
    let reused = false
    await adminDb().runTransaction(async (tx) => {
      const existing = await tx.get(ref)
      if (existing.exists) {
        const prior = existing.data()
        if (!prior || prior.firmId !== caller.firmId || prior.createdBy !== caller.uid) throw notFound()
        reused = true
        await audit.stage(tx, "allow", "ok")
        return
      }
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, row)
    })
    audit.committed()
    if (reused) {
      const prior = (await ref.get()).data()
      if (!prior || prior.firmId !== caller.firmId || prior.createdBy !== caller.uid) throw notFound()
      const storedMatter = typeof prior.matterId === "string" ? prior.matterId : matterId
      const storedClass = isKnownClassification(prior?.classification) ? prior.classification : classification
      if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()
      if (storedMatter !== null) await matterClassification(caller, storedMatter)
      return { sessionId: ref.id, matterId: storedMatter, classification: storedClass, reused: true as const }
    }
    return { sessionId: ref.id, matterId, classification }
  },
}

export const subscribeTopicOp: FirmOperation<{ subscriptionId: string; matterId: string | null; classification: Classification }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseOptionalMatter(data)
    if (matterId !== null) recordOperationMatter(matterId)
    await requireResearch(caller, matterId ?? undefined)
    const topic = parseQueryText(data.topic ?? data.q)
    const classification =
      matterId === null ? ("confidential" as Classification) : await matterClassification(caller, matterId)
    audit.classification = classification
    const ref = adminDb().collection(SUBSCRIPTIONS).doc()
    audit.target = `${SUBSCRIPTIONS}/${ref.id}`
    const row = {
      firmId: caller.firmId,
      matterId,
      topic,
      classification,
      createdBy: caller.uid,
      createdAt: FieldValue.serverTimestamp(),
      delivery: "stored_only" as const,
    }
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, row)
    })
    audit.committed()
    return { subscriptionId: ref.id, matterId, classification }
  },
}

export const createResearchNoteOp: FirmOperation<{ noteId: string; note: ResearchNoteView }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const proposition = parseProposition(data.proposition)
    const matterIdsRaw = data.matterIds
    const matterIds: string[] = []
    if (Array.isArray(matterIdsRaw)) {
      for (const id of matterIdsRaw) {
        if (typeof id !== "string" || !isSafeDocId(id)) throw badQuery()
        matterIds.push(id)
      }
    }
    const singleMatter = parseOptionalMatter(data)
    if (singleMatter !== null && !matterIds.includes(singleMatter)) matterIds.push(singleMatter)
    for (const id of matterIds) recordOperationMatter(id)
    const classification =
      matterIds.length === 0 ? ("confidential" as Classification) : await noteClassification(caller, matterIds)
    audit.classification = classification
    const asAtDate = parseAsAtDate(data.asAtDate) ?? parseAsAtDate(data.asAt)
    const ref = adminDb().collection(NOTES).doc()
    audit.target = `${NOTES}/${ref.id}`
    const base = {
      firmId: caller.firmId,
      proposition,
      propositionAcceptedAt: FieldValue.serverTimestamp(),
      area: typeof data.area === "string" ? data.area.trim() || null : null,
      forum: typeof data.forum === "string" ? data.forum.trim() || null : null,
      asAtDate,
      matterIds,
      classification,
      origin: "asked" as const,
      status: "active" as const,
      templateVersion: 1,
      citationsInForce: [] as NoteCitation[],
      removed: [] as unknown[],
      statutes: [] as unknown[],
      proposals: [] as unknown[],
      alerts: [] as unknown[],
      runLog: [] as unknown[],
      currentVersion: 1,
      maxCitationClassification: classification,
      createdBy: caller.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.create(ref, base)
      tx.create(adminDb().collection(NOTE_VERSIONS).doc(`${ref.id}_1`), {
        firmId: caller.firmId,
        noteId: ref.id,
        version: 1,
        author: caller.uid,
        changedFields: ["proposition"],
        classification,
        maxCitationClassification: classification,
        proposition,
        createdAt: FieldValue.serverTimestamp(),
      })
    })
    audit.committed()
    const saved = (await ref.get()).data()!
    return {
      noteId: ref.id,
      classification,
      matterId: singleMatter ?? (matterIds.length === 1 ? matterIds[0]! : null),
      matterIds,
      note: await noteViewForCaller(caller, ref.id, saved),
    }
  },
}

export const getResearchNoteOp: FirmOperation<{ note: ResearchNoteView }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const noteId = parseNoteId(data.noteId)
    audit.target = `${NOTES}/${noteId}`
    const snap = await adminDb().collection(NOTES).doc(noteId).get()
    const row = snap.data()
    if (!row || row.firmId !== caller.firmId) throw notFound()
    await assertCanSeeNote(caller, row)
    await audit.allow()
    return { note: await noteViewForCaller(caller, noteId, row) }
  },
}

export const listResearchNotesOp: FirmOperation<{
  items: ResearchNoteView[]
  nextCursor: string | null
  counts: { notes: number; citationsInForce: number; removed: number; proposals: number; alerts: number }
}> = {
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
      .collection(NOTES)
      .where("firmId", "==", caller.firmId)
      .orderBy("updatedAt", "desc")
      .orderBy(FieldPath.documentId(), "desc")
    if (after) q = q.startAfter(Timestamp.fromDate(new Date(after.sortKey)), after.id)
    const snap = await q.limit(limit + 1).get()
    const docs = snap.docs.slice(0, limit)
    const items: ResearchNoteView[] = []
    let citationsInForce = 0
    let removed = 0
    let proposals = 0
    let alerts = 0
    for (const doc of docs) {
      const row = doc.data()
      if (!(await visibleNote(caller, row))) continue
      const view = await noteViewForCaller(caller, doc.id, row)
      items.push(view)
      citationsInForce += view.citationsInForce.length
      removed += view.removed.length
      proposals += view.proposalsCount
      alerts += view.alertsCount
    }
    const last = docs.at(-1)
    const next =
      snap.size > limit && last
        ? encodeCursor((last.data().updatedAt as Timestamp).toDate().toISOString(), last.id)
        : null
    await audit.allow()
    return {
      items,
      nextCursor: next,
      counts: { notes: items.length, citationsInForce, removed, proposals, alerts },
    }
  },
}

export const listResearchNoteVersionsOp: FirmOperation<{ items: Array<Record<string, unknown>> }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const noteId = parseNoteId(data.noteId)
    const note = (await adminDb().collection(NOTES).doc(noteId).get()).data()
    if (!note || note.firmId !== caller.firmId) throw notFound()
    await assertCanSeeNote(caller, note)
    audit.target = `${NOTES}/${noteId}`
    const snap = await adminDb().collection(NOTE_VERSIONS).where("noteId", "==", noteId).orderBy("version", "asc").get()
    const items = snap.docs.map((doc) => {
      const row = doc.data()
      return {
        version: row.version,
        author: row.author,
        changedFields: row.changedFields,
        classification: row.classification,
        createdAt: iso(row.createdAt),
      }
    })
    await audit.allow()
    return { items }
  },
}

function mergeCitations(existing: NoteCitation[], hits: ResearchSearchItem[]): NoteCitation[] {
  const seen = new Set(existing.map((c) => c.corpusId))
  const out = [...existing]
  let n = existing.length
  for (const hit of hits) {
    if (seen.has(hit.corpusId)) continue
    if (out.length >= MAX_IN_FORCE) break
    seen.add(hit.corpusId)
    n += 1
    const prior = existing.find((row) => row.corpusId === hit.corpusId)
    out.push({
      citationNo: n,
      corpusId: hit.corpusId,
      citation: hit.citation,
      locator: hit.locator,
      score: hit.score,
      treatment: hit.treatment,
      treatmentAlert: hit.treatmentAlert,
      classification: prior?.classification ?? hit.classification,
    })
  }
  return out
}

export const runResearchNoteOp: FirmOperation<{ note: ResearchNoteView; added: number }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requireResearch(caller)
    const noteId = parseNoteId(data.noteId)
    const noteRef = adminDb().collection(NOTES).doc(noteId)
    const noteSnap = await noteRef.get()
    const note = noteSnap.data()
    if (!note || note.firmId !== caller.firmId) throw notFound()
    const runNo = data.runNo === undefined ? nextRunNoFromNote(note) : parseRunNo(data.runNo)
    await assertCanSeeNote(caller, note)
    audit.target = `${NOTES}/${noteId}`
    audit.classification = (note.classification as Classification) ?? "confidential"
    const runKey = `${noteId}:${runNo}`
    const existingRun = Array.isArray(note.runLog) ? note.runLog.find((r) => typeof r === "object" && r !== null && (r as { key?: string }).key === runKey) : null
    if (existingRun) {
      await audit.allow()
      return { note: await noteViewForCaller(caller, noteId, note), added: 0 }
    }
    const proposition = typeof note.proposition === "string" ? note.proposition : ""
    const hits = await runCaseSearch(caller, proposition, MAX_IN_FORCE)
    const before: NoteCitation[] = Array.isArray(note.citationsInForce) ? note.citationsInForce : []
    const merged = mergeCitations(before, hits)
    const added = merged.length - before.length
    const matterIds = Array.isArray(note.matterIds) ? note.matterIds.filter((id): id is string => typeof id === "string") : []
    const newIds = merged.filter((row) => !before.some((b) => b.corpusId === row.corpusId)).map((c) => c.corpusId)
    const nextClassification = await researchNoteMonotonicClassification(note, matterIds, newIds)
    const priorCitationMax = storedMaxCitationClassification(note)
    const nextMaxCitation = monotonicMaxCitation(
      priorCitationMax,
      await syncMaxCitationClassification({
        ...note,
        citationsInForce: merged,
        classification: nextClassification,
      })
    )
    const nextVersion = (typeof note.currentVersion === "number" ? note.currentVersion : 1) + 1
    await adminDb().runTransaction(async (tx: Transaction) => {
      await audit.stage(tx, "allow", "ok")
      tx.update(noteRef, {
        citationsInForce: merged,
        classification: nextClassification,
        maxCitationClassification: nextMaxCitation,
        currentVersion: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
        runLog: FieldValue.arrayUnion({ key: runKey, at: new Date().toISOString(), added }),
      })
      tx.create(adminDb().collection(NOTE_VERSIONS).doc(`${noteId}_${nextVersion}`), {
        firmId: caller.firmId,
        noteId,
        version: nextVersion,
        author: caller.uid,
        changedFields: ["citationsInForce", "classification"],
        classification: nextClassification,
        maxCitationClassification: nextMaxCitation,
        added,
        createdAt: FieldValue.serverTimestamp(),
      })
    })
    audit.committed()
    const saved = (await noteRef.get()).data()!
    return { note: await noteViewForCaller(caller, noteId, saved), added }
  },
}