/**
 * Module 21 citation viewer (spec L19.7). Read-only over the corpus port.
 * A pin records the citation identity and its label, never the judgment text.
 * Search and open do not take a matter id (L19.11). A row the caller cannot
 * see is omitted from a list and is 404 citation_not_found on open.
 */
import { createHash } from "node:crypto"
import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { clearanceCovers, higherClassification, isClassification, type Classification } from "@/platform/p1/types"
import {
  presentCitation,
  visibleTo,
  parseReporter,
  parseSearchText,
  projectHits,
  type CitationDetail,
  type CitationHit,
} from "@/platform/library/citationView"
import { normaliseCitation } from "@/services/d4-2/citations"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { adminDb } from "../admin"
import { parsePage } from "../d1/pagination"
import { HttpError } from "../http/errors"
import type { Data, FirmOperation } from "../p5/common"
import { isFirestoreDocId } from "../p5/common"
import type { Caller } from "../p5/auth"
import { checkPermission } from "../p5/permission"
import { activeCitationCorpus, type CitationCorpus, type CitationLookup } from "./citationCorpus"
import { openCitationCursor, sealCitationCursor, type CitationCursorKind } from "./citationCursor"

const PINS = "citation_pins"
const PIN_READ = 100

const badQuery = () => new HttpError(400, "invalid_query")
const notFound = () => new HttpError(404, "citation_not_found")

async function requireResearch(caller: Caller, matterId?: string): Promise<void> {
  const decision = await checkPermission(caller, "research", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  throw new HttpError(403, "permission_denied")
}

async function useCorpus<T>(fn: (corpus: CitationCorpus) => Promise<T>): Promise<T> {
  try {
    return await fn(activeCitationCorpus())
  } catch (err) {
    if (err instanceof HttpError) throw err
    if (err instanceof CorpusUnavailableError) throw new HttpError(503, "corpus_unavailable")
    throw err
  }
}

function lookup(data: Data): CitationLookup {
  const hasId = data.id !== undefined && data.id !== ""
  const hasCitation = data.citation !== undefined && data.citation !== ""
  if (hasId === hasCitation) throw badQuery()
  if (hasId) {
    if (typeof data.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.id)) throw badQuery()
    return { id: data.id }
  }
  if (typeof data.citation !== "string") throw badQuery()
  if (data.citation.trim().length > 200) throw new HttpError(400, "invalid_citation")
  const citation = normaliseCitation(data.citation)
  if (citation === null || citation.length > 200) throw new HttpError(400, "invalid_citation")
  return { citation }
}

function boundCursor(kind: CitationCursorKind, q: string, reporter: string | null, token: string | null): string | null {
  if (token === null) return null
  return openCitationCursor(token, { kind, q, reporter: reporter ?? "" })
}

function sealPage(kind: CitationCursorKind, q: string, reporter: string | null, inner: string | null): string | null {
  if (inner === null) return null
  return sealCitationCursor({ kind, q, reporter: reporter ?? "", inner })
}

function optionalMatter(data: Data): string | null {
  if (data.matterId === undefined || data.matterId === null || data.matterId === "") return null
  if (typeof data.matterId !== "string" || !isFirestoreDocId(data.matterId)) throw new HttpError(400, "invalid_matter")
  return data.matterId
}

async function openVisible(caller: Caller, key: CitationLookup): Promise<CitationDetail> {
  const detail = await useCorpus((corpus) => corpus.get(key))
  if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) throw notFound()
  return detail
}

function pinId(firmId: string, matterId: string | null, citation: string): string {
  const digest = createHash("sha256").update(`${firmId}\n${matterId ?? ""}\n${citation}`).digest("hex").slice(0, 32)
  return `pin_${digest}`
}

async function matterFloor(caller: Caller, matterId: string): Promise<Classification> {
  const snap = await adminDb().collection("matters").doc(matterId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId) throw new HttpError(404, "matter_not_found")
  if (!isClassification(data.classification)) throw new HttpError(403, "permission_denied")
  return data.classification
}

export const searchCitationsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "citation.search",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const q = parseSearchText(data.q)
    const reporter = parseReporter(data.reporter)
    if (q === null || !reporter.ok) throw badQuery()
    const { limit, cursor } = parsePage(data)
    const inner = boundCursor("search", q, reporter.reporter, cursor)
    await requireResearch(caller)
    const page = await useCorpus((corpus) => corpus.search({ q, reporter: reporter.reporter, limit, cursor: inner }))
    await audit.allow()
    return {
      source: page.source,
      items: projectHits(caller.clearanceLevel, page.items),
      nextCursor: sealPage("search", q, reporter.reporter, page.nextCursor),
    }
  },
}

export const getCitationOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "citation.get",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const key = lookup(data)
    await requireResearch(caller)
    const detail = presentCitation(await openVisible(caller, key))
    audit.target = `citations/${detail.id}`
    await audit.allow()
    return detail
  },
}

export const getLandmarksOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "citation.landmarks",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const q = data.q === undefined || data.q === "" ? null : parseSearchText(data.q)
    if (data.q !== undefined && data.q !== "" && q === null) throw badQuery()
    const reporter = parseReporter(data.reporter)
    if (!reporter.ok) throw badQuery()
    const { limit, cursor } = parsePage(data)
    const query = q ?? ""
    const inner = boundCursor("landmarks", query, reporter.reporter, cursor)
    await requireResearch(caller)
    const page = await useCorpus((corpus) =>
      corpus.landmarks({ q, reporter: reporter.reporter, limit, cursor: inner })
    )
    await audit.allow()
    return {
      source: page.source,
      items: projectHits(caller.clearanceLevel, page.items),
      nextCursor: sealPage("landmarks", query, reporter.reporter, page.nextCursor),
      landmarkFlag: page.landmarkFlag,
    }
  },
}

export const getTreatmentOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "citation.treatment",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const key = lookup(data)
    await requireResearch(caller)
    const detail = presentCitation(await openVisible(caller, key))
    await audit.allow()
    return {
      id: detail.id,
      citation: detail.citation,
      treatment: detail.treatment,
      overruledBy: detail.overruledBy,
      source: detail.source,
      textCaution: detail.textCaution,
      confidence: detail.confidence,
      sourceTrust: detail.sourceTrust,
    }
  },
}

type PinView = {
  id: string
  citation: string
  judgmentId: string
  caseTitle: string | null
  reporter: string | null
  classification: Classification
  matterId: string | null
  createdAt: string
}

function pinView(id: string, data: DocumentData): PinView | null {
  if (typeof data.citation !== "string" || typeof data.judgmentId !== "string") return null
  if (!isClassification(data.classification)) return null
  const created = data.createdAt
  const createdAt = created instanceof Timestamp ? created.toDate().toISOString() : null
  if (createdAt === null) return null
  const matterId = data.matterId === null || data.matterId === undefined ? null : typeof data.matterId === "string" ? data.matterId : null
  if (data.matterId !== null && data.matterId !== undefined && matterId === null) return null
  return {
    id,
    citation: data.citation,
    judgmentId: data.judgmentId,
    caseTitle: typeof data.caseTitle === "string" ? data.caseTitle : null,
    reporter: typeof data.reporter === "string" ? data.reporter : null,
    classification: data.classification,
    matterId,
    createdAt,
  }
}

export const listCitationPinsOp: FirmOperation<{ items: PinView[]; truncated: boolean }> = {
  auth: "firm",
  kind: "general",
  action: "citation.pins",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = optionalMatter(data)
    await requireResearch(caller, matterId ?? undefined)
    const scoped = adminDb().collection(PINS).where("firmId", "==", caller.firmId)
    const snap = await (matterId === null ? scoped.where("matterId", "==", null) : scoped.where("matterId", "==", matterId))
      .limit(PIN_READ)
      .get()
    const items = snap.docs
      .map((doc) => pinView(doc.id, doc.data()))
      .filter((row): row is PinView => row !== null)
      .filter((row) => visibleTo(caller.clearanceLevel, row.classification))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1))
    await audit.allow()
    return { items, truncated: snap.size >= PIN_READ }
  },
}

export const pinCitationOp: FirmOperation<{ id: string; citation: string; classification: Classification }> = {
  auth: "firm",
  kind: "general",
  action: "citation.pin",
  target: "citation",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = optionalMatter(data)
    await requireResearch(caller, matterId ?? undefined)
    const key = lookup(data)
    const detail = await openVisible(caller, key)
    const floor = matterId === null ? null : await matterFloor(caller, matterId)
    const classification = floor === null ? detail.classification : higherClassification(detail.classification, floor)
    if (!clearanceCovers(caller.clearanceLevel, classification)) throw new HttpError(403, "permission_denied")
    const id = pinId(caller.firmId, matterId, detail.citation)
    audit.target = `${PINS}/${id}`
    audit.classification = classification
    const ref = adminDb().collection(PINS).doc(id)
    await adminDb().runTransaction(async (tx) => {
      const existing = await tx.get(ref)
      if (existing.exists) throw new HttpError(409, "citation_pin_exists")
      await audit.stage(tx, "allow", "ok")
      tx.create(ref, {
        firmId: caller.firmId,
        matterId,
        citation: detail.citation,
        judgmentId: detail.id,
        caseTitle: detail.caseTitle,
        reporter: detail.reporter,
        classification,
        createdBy: caller.uid,
        createdAt: Timestamp.now(),
      })
    })
    audit.committed()
    return { id, citation: detail.citation, classification }
  },
}

export type { CitationHit }
