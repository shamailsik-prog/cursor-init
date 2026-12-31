/**
 * D7 Trial Case Analyzer HTTP operations.
 * Selects existing matter documents and drafts. Deterministic extractive brief.
 * No bundle split, new OCR, matter auto-create, court dispatch, or provider call.
 */
import { FieldValue } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { recordOperationMatter } from "@/platform/retention/operationMatters"
import { adminDb } from "../../admin"
import { exportBytes, type ExportFormat } from "../../d4/contractMaker/exportBinary"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { buildBriefFromSources, markPresentedBrief, renderBriefBody } from "./extract"
import {
  aggregateLabels,
  listTrialCandidates,
  loadSelectedSource,
  neverLower,
  parseConfirmedPage,
  parseKind,
  parseTranscription,
  requireTrialMatter,
  type TrialSelection,
} from "./sources"
import {
  TRIAL_BRIEFS,
  TRIAL_STATUSES,
  type TrialBriefRecord,
  type TrialStatus,
} from "./types"
import { notFound } from "../../d3/ocr/access"

const MAX_ITEMS = 40
const badBody = () => new HttpError(400, "invalid_body")
const badQuery = () => new HttpError(400, "invalid_query")

/**
 * Test seam only. Production never sets it, and it is inert when NODE_ENV is "production".
 * Runs inside the write transaction, immediately before the prior brief is read.
 */
export const trialBriefTestSeam: { beforePriorRead?: () => Promise<void> } = {}

function priorReadSeam(): typeof trialBriefTestSeam {
  return process.env.NODE_ENV === "production" ? {} : trialBriefTestSeam
}

function parseMatterId(value: unknown, error: HttpError): string {
  if (!isSafeDocId(value)) throw error
  return value
}

function parseFormat(value: unknown): ExportFormat {
  if (value === "pdf" || value === "docx") return value
  throw badBody()
}

function parseItems(raw: unknown): TrialSelection[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ITEMS) throw badBody()
  const seen = new Set<string>()
  const items: TrialSelection[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") throw badBody()
    const rec = row as Record<string, unknown>
    const kind = parseKind(rec.kind)
    if (!isSafeDocId(rec.id)) throw badBody()
    const key = `${kind}:${rec.id}`
    if (seen.has(key)) throw badBody()
    seen.add(key)
    items.push({
      kind,
      id: rec.id,
      confirmedPage: parseConfirmedPage(rec.confirmedPage),
      transcription: parseTranscription(rec.transcription),
    })
  }
  return items
}

function briefRef(matterId: string) {
  return adminDb().collection(TRIAL_BRIEFS).doc(matterId)
}

function asStatus(value: unknown): TrialStatus | null {
  return typeof value === "string" && (TRIAL_STATUSES as readonly string[]).includes(value) ? (value as TrialStatus) : null
}

function storedSelections(row: FirebaseFirestore.DocumentData): TrialSelection[] {
  const sources = Array.isArray(row.sources) ? row.sources : []
  const transcriptions =
    row.transcriptions && typeof row.transcriptions === "object" && !Array.isArray(row.transcriptions)
      ? (row.transcriptions as Record<string, unknown>)
      : {}
  const items: TrialSelection[] = []
  for (const source of sources) {
    if (source === null || typeof source !== "object") throw notFound()
    const rec = source as Record<string, unknown>
    let kind
    let confirmedPage
    try {
      kind = parseKind(rec.kind)
      confirmedPage = parseConfirmedPage(rec.confirmedPage)
    } catch {
      throw notFound()
    }
    if (!isSafeDocId(rec.id)) throw notFound()
    const key = `${kind}:${rec.id}`
    const storedText = transcriptions[key]
    items.push({
      kind,
      id: rec.id,
      confirmedPage,
      transcription: typeof storedText === "string" ? storedText : null,
    })
  }
  if (items.length === 0) throw notFound()
  return items
}

async function liveBriefState(
  caller: Caller,
  matterId: string,
  selections: TrialSelection[]
): Promise<{
  matterLabel: Classification
  loaded: Awaited<ReturnType<typeof loadSelectedSource>>[]
  classification: Classification
  fingerprints: string[]
}> {
  const matterLabel = await requireTrialMatter(caller, matterId)
  recordOperationMatter(matterId)
  const loaded = []
  for (const selection of selections) {
    loaded.push(await loadSelectedSource(caller, matterId, selection))
  }
  const classification = aggregateLabels(matterLabel, loaded)
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  return { matterLabel, loaded, classification, fingerprints: loaded.map((row) => row.fingerprint) }
}

function presentBrief(
  matterId: string,
  row: FirebaseFirestore.DocumentData,
  classification: Classification,
  status: TrialStatus
): Record<string, unknown> {
  const marked = markPresentedBrief({
    chronology: Array.isArray(row.chronology) ? row.chronology : [],
    undated: Array.isArray(row.undated) ? row.undated : [],
    orders: Array.isArray(row.orders) ? row.orders : [],
    overview: row.overview,
  })
  return {
    matterId,
    classification,
    status,
    groundedOnly: true,
    sources: row.sources,
    chronology: marked.chronology,
    undated: marked.undated,
    orders: marked.orders,
    unread: row.unread,
    overview: marked.overview,
    stored: true,
    filed: false,
    transmitted: false,
  }
}

async function buildAndStore(
  caller: Caller,
  matterId: string,
  selections: TrialSelection[],
  audit: { classification: Classification; stage: (tx: FirebaseFirestore.Transaction, decision: "allow", reason: string) => Promise<void> }
): Promise<Record<string, unknown>> {
  const live = await liveBriefState(caller, matterId, selections)
  const readable = live.loaded.flatMap((row) => (row.readable ? [row.readable] : []))
  const unread = live.loaded.flatMap((row) => (row.unread ? [row.unread] : []))
  const built = buildBriefFromSources(readable, unread)
  const transcriptions: Record<string, string> = {}
  for (const selection of selections) {
    if (selection.transcription) transcriptions[`${selection.kind}:${selection.id}`] = selection.transcription
  }
  const record: TrialBriefRecord & {
    transcriptions: Record<string, string>
    updatedAt: FirebaseFirestore.FieldValue
    updatedBy: string
  } = {
    firmId: caller.firmId,
    matterId,
    classification: live.classification,
    status: "fresh",
    groundedOnly: true,
    sources: live.loaded.map((row) => ({
      kind: row.kind,
      id: row.id,
      title: row.title,
      fingerprint: row.fingerprint,
      confirmedPage: row.confirmedPage,
    })),
    chronology: built.chronology,
    undated: built.undated,
    orders: built.orders,
    unread: built.unread,
    overview: built.overview,
    transcriptions,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: caller.uid,
  }
  let classification = live.classification
  await adminDb().runTransaction(async (tx) => {
    const beforePrior = priorReadSeam().beforePriorRead
    if (beforePrior) await beforePrior()
    const prior = (await tx.get(briefRef(matterId))).data()
    if (prior && !isKnownClassification(prior.classification)) throw notFound()
    classification = neverLower(prior?.classification, live.classification)
    if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
    audit.classification = classification
    await audit.stage(tx, "allow", "ok")
    tx.set(briefRef(matterId), { ...record, classification })
  })
  return presentBrief(matterId, { ...record, classification }, classification, "fresh")
}

/**
 * D7 replay gate. Re-runs the same live checks as a fresh read: membership that is
 * not explicitly inactive, an allowed role, and live matter, document, OCR, draft
 * and draft-version labels.
 * Any refusal is 404, including a role that a fresh call would answer 403.
 */
export async function assertTrialReplayLive(caller: Caller, data: unknown): Promise<void> {
  try {
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw notFound()
    const matterId = parseMatterId((data as Record<string, unknown>).matterId, notFound())
    await readLiveBrief(caller, matterId)
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    throw notFound()
  }
}

async function readLiveBrief(caller: Caller, matterId: string): Promise<Record<string, unknown>> {
  const snap = await briefRef(matterId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) throw notFound()
  if (!isKnownClassification(row.classification)) throw notFound()
  const status = asStatus(row.status)
  if (status === null) throw notFound()
  const selections = storedSelections(row)
  const live = await liveBriefState(caller, matterId, selections)
  const classification = neverLower(row.classification, live.classification)
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const storedPrints = Array.isArray(row.sources)
    ? row.sources.map((source: { fingerprint?: unknown }) => (typeof source.fingerprint === "string" ? source.fingerprint : ""))
    : []
  const stale =
    storedPrints.length !== live.fingerprints.length || storedPrints.some((print: string, index: number) => print !== live.fingerprints[index])
  return presentBrief(matterId, row, classification, stale ? "stale" : status)
}

export const listTrialSourcesOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, badQuery())
    audit.target = `matters/${matterId}`
    const classification = await requireTrialMatter(caller, matterId)
    recordOperationMatter(matterId)
    audit.classification = classification
    const items = await listTrialCandidates(caller, matterId)
    await audit.allow()
    return { matterId, classification, items }
  },
}

export const ingestTrialFileOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: TRIAL_BRIEFS,
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, badBody())
    audit.target = `${TRIAL_BRIEFS}/${matterId}`
    const items = parseItems(data.items)
    return buildAndStore(caller, matterId, items, audit)
  },
}

export const getTrialBriefOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: TRIAL_BRIEFS,
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, badQuery())
    audit.target = `${TRIAL_BRIEFS}/${matterId}`
    await requireTrialMatter(caller, matterId)
    const brief = await readLiveBrief(caller, matterId)
    audit.classification = brief.classification as Classification
    await audit.allow()
    return brief
  },
}

export const refreshTrialBriefOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: TRIAL_BRIEFS,
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, badBody())
    audit.target = `${TRIAL_BRIEFS}/${matterId}`
    const snap = await briefRef(matterId).get()
    const row = snap.data()
    if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) throw notFound()
    const items = data.items === undefined ? storedSelections(row) : parseItems(data.items)
    return buildAndStore(caller, matterId, items, audit)
  },
}

export const exportTrialBriefOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: TRIAL_BRIEFS,
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, badBody())
    audit.target = `${TRIAL_BRIEFS}/${matterId}`
    const format = parseFormat(data.format)
    await requireTrialMatter(caller, matterId)
    const brief = await readLiveBrief(caller, matterId)
    audit.classification = brief.classification as Classification
    const body = renderBriefBody({
      matterId,
      classification: String(brief.classification),
      status: String(brief.status),
      chronology: brief.chronology as TrialBriefRecord["chronology"],
      undated: brief.undated as TrialBriefRecord["undated"],
      orders: brief.orders as TrialBriefRecord["orders"],
      unread: brief.unread as TrialBriefRecord["unread"],
      overview: brief.overview as TrialBriefRecord["overview"],
    })
    const exported = exportBytes(format, `Trial brief ${matterId}`, body)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    return {
      matterId,
      classification: brief.classification,
      status: brief.status,
      filename: `trial-brief-${matterId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      format,
      stored: true,
      filed: false,
      transmitted: false,
    }
  },
}
