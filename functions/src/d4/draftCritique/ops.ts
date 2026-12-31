/**
 * L11.1 Draft Reviewer / Critique HTTP operations.
 * Advisory only: never writes the saved draft, never approves, never replaces the citation or approval gate.
 * Deterministic critique works without a provider. No URL fetch (OR-4).
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { getDocumentType, listDocumentTypes } from "@/platform/d4/doctypes"
import { adminDb } from "../../admin"
import { parsePage } from "../../d1/pagination"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { exportBytes, type ExportFormat } from "../contractMaker/exportBinary"
import { loadStyleProfileForConsumer } from "../styleLearner/loadProfile"
import {
  badQuery,
  isNonDraftKind,
  labelled,
  liveDraftLabel,
  loadMatterLabel,
  maxClassification,
  memberActive,
  neverLower,
  notFound,
  parseId,
  parseKind,
  readDraftBody,
  readDraftVersion,
  requireDraftRead,
  withinClearance,
} from "./access"
import { docxCritiqueText } from "./docxSource"
import { runDeterministicCritique } from "./engine"
import { draftCritiqueId } from "./ids"
import {
  ADVISORY_BANNER,
  CRITIQUE_KINDS,
  DRAFT_CRITIQUES,
  MAX_SOURCE_CHARS,
  SUGGESTION_STATUSES,
  type CritiqueKind,
  type CritiqueSuggestion,
  type CritiqueView,
  type SuggestionStatus,
} from "./types"

const FETCH_FIELDS = ["url", "href", "sourceUrl", "fetchUrl", "pageUrl", "remoteUrl"] as const
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/

const critiques = () => adminDb().collection(DRAFT_CRITIQUES)

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
}

function refuseFetch(data: Data): void {
  for (const key of FETCH_FIELDS) {
    if (data[key] !== undefined && data[key] !== null && data[key] !== "") throw badQuery()
  }
}

function capText(text: string): string {
  return text.length > MAX_SOURCE_CHARS ? text.slice(0, MAX_SOURCE_CHARS) : text
}

function parseDocumentTypeId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw badQuery()
  const id = value.trim()
  if (!getDocumentType(id)) throw new HttpError(400, "unknown_document_type")
  return id
}

function parseClassification(value: unknown): Classification {
  if (!isKnownClassification(value)) throw badQuery()
  return value
}

function readPaste(data: Data): string {
  if (typeof data.text !== "string" || data.text.trim() === "") throw badQuery()
  if (CONTROL.test(data.text)) throw badQuery()
  return capText(data.text)
}

function readDocx(data: Data): string {
  if (typeof data.docxBase64 !== "string" || data.docxBase64 === "") throw badQuery()
  let bytes: Buffer
  try {
    bytes = Buffer.from(data.docxBase64, "base64")
  } catch {
    throw badQuery()
  }
  if (bytes.length === 0) throw badQuery()
  const extracted = docxCritiqueText(bytes)
  if (extracted === null || extracted.text.trim() === "") throw badQuery()
  if (extracted.truncated) throw new HttpError(400, "docx_too_long")
  return extracted.text
}

async function foldLive(
  caller: Caller,
  row: DocumentData
): Promise<{ label: Classification; matterId: string } | null> {
  if (row.firmId !== caller.firmId) return null
  const stored = labelled(row.classification)
  if (stored === null) return null
  if (typeof row.matterId !== "string" || row.matterId === "") return null
  if (!(CRITIQUE_KINDS as readonly string[]).includes(row.kind)) return null
  if (!(await memberActive(caller, row.matterId))) return null
  let matterLabel: Classification
  try {
    matterLabel = await loadMatterLabel(caller, row.matterId)
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) return null
    throw err
  }
  let live = maxClassification(stored, matterLabel)
  if (row.kind === "draft") {
    const draftId = typeof row.draftId === "string" ? row.draftId : ""
    if (!draftId) return null
    const draftLabel = await liveDraftLabel(caller.firmId, draftId)
    if (draftLabel === null) return null
    live = maxClassification(live, draftLabel)
  } else if (!isNonDraftKind(row.kind)) {
    return null
  }
  if (!withinClearance(live, caller.clearanceLevel)) return null
  return { label: live, matterId: row.matterId }
}

function asSuggestions(value: unknown): CritiqueSuggestion[] {
  if (!Array.isArray(value)) return []
  return value.filter((row): row is CritiqueSuggestion => {
    if (row === null || typeof row !== "object") return false
    const rec = row as CritiqueSuggestion
    return typeof rec.suggestionId === "string" && (SUGGESTION_STATUSES as readonly string[]).includes(rec.status)
  })
}

function viewOf(id: string, row: DocumentData, label: Classification): CritiqueView {
  const kind = parseKind(row.kind)
  return {
    critiqueId: id,
    matterId: row.matterId,
    kind,
    draftId: kind === "draft" && typeof row.draftId === "string" ? row.draftId : null,
    draftVersion: typeof row.draftVersion === "number" ? row.draftVersion : null,
    documentTypeId: typeof row.documentTypeId === "string" ? row.documentTypeId : "",
    classification: label,
    sourceText: typeof row.sourceText === "string" ? row.sourceText : "",
    appliedBody: typeof row.appliedBody === "string" ? row.appliedBody : "",
    gaps: Array.isArray(row.gaps) ? row.gaps : [],
    contentions: Array.isArray(row.contentions) ? row.contentions : [],
    suggestions: asSuggestions(row.suggestions),
    repetitions: Array.isArray(row.repetitions) ? row.repetitions : [],
    inconsistencies: Array.isArray(row.inconsistencies) ? row.inconsistencies : [],
    styleObservations: Array.isArray(row.styleObservations) ? row.styleObservations : [],
    readiness:
      row.readiness && typeof row.readiness === "object"
        ? row.readiness
        : { verdict: "not_ready", reason: "Advisory: readiness was not stored." },
    advisory: ADVISORY_BANNER,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

async function loadCritique(caller: Caller, critiqueId: string): Promise<{ row: DocumentData; label: Classification }> {
  if (!isSafeDocId(critiqueId)) throw notFound()
  const snap = await critiques().doc(critiqueId).get()
  const row = snap.data()
  if (!row) throw notFound()
  const live = await foldLive(caller, row)
  if (!live) throw notFound()
  return { row, label: live.label }
}

export async function loadCritiqueForReplay(caller: Caller, critiqueId: string): Promise<void> {
  await loadCritique(caller, critiqueId)
}

export const listCritiqueInputsOp: FirmOperation<{
  documentTypes: Array<{ id: string; name: string }>
  drafts: Array<{ draftId: string; title: string; documentTypeId: string; classification: Classification; currentVersion: number }>
  critiques: Array<{ critiqueId: string; kind: CritiqueKind; documentTypeId: string; classification: Classification; readiness: string }>
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: DRAFT_CRITIQUES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const matterId = parseId(data.matterId)
    await requireDraftRead(caller, matterId)
    const matterLabel = await loadMatterLabel(caller, matterId)
    audit.classification = matterLabel
    audit.target = `matters/${matterId}`
    const { limit } = parsePage(data)
    const draftSnap = await adminDb()
      .collection("drafts")
      .where("firmId", "==", caller.firmId)
      .where("matterId", "==", matterId)
      .limit(80)
      .get()
    const drafts = []
    for (const doc of draftSnap.docs) {
      const row = doc.data()
      const header = labelled(row.classification)
      if (header === null) continue
      const draftLabel = await liveDraftLabel(caller.firmId, doc.id)
      if (draftLabel === null) continue
      const live = maxClassification(draftLabel, matterLabel)
      if (!withinClearance(live, caller.clearanceLevel)) continue
      drafts.push({
        draftId: doc.id,
        title: typeof row.title === "string" ? row.title : "",
        documentTypeId: typeof row.documentTypeId === "string" ? row.documentTypeId : "",
        classification: live,
        currentVersion: typeof row.currentVersion === "number" ? row.currentVersion : 1,
      })
    }
    const critiqueSnap = await critiques().where("matterId", "==", matterId).limit(80).get()
    const critiqueRows = []
    for (const doc of critiqueSnap.docs) {
      const row = doc.data()
      if (row.firmId !== caller.firmId || row.matterId !== matterId) continue
      const live = await foldLive(caller, row)
      if (!live) continue
      critiqueRows.push({
        critiqueId: doc.id,
        kind: row.kind as CritiqueKind,
        documentTypeId: typeof row.documentTypeId === "string" ? row.documentTypeId : "",
        classification: live.label,
        readiness: typeof row.readiness?.verdict === "string" ? row.readiness.verdict : "not_ready",
      })
    }
    await audit.allow()
    return {
      documentTypes: listDocumentTypes({}).map((row) => ({ id: row.id, name: row.name })),
      drafts: drafts.slice(0, limit),
      critiques: critiqueRows.slice(0, limit),
    }
  },
}

export const reviewDraftOp: FirmOperation<CritiqueView> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: DRAFT_CRITIQUES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const kind = parseKind(data.kind)
    const documentTypeId = parseDocumentTypeId(data.documentTypeId)
    let matterId: string
    let text: string
    let draftId: string | null = null
    let draftVersion: number | null = null
    const labels: Classification[] = []
    if (kind === "draft") {
      draftId = parseId(data.draftId)
      const draft = await readDraftBody(caller, draftId)
      matterId = draft.matterId
      if (typeof data.matterId === "string" && data.matterId !== "" && data.matterId !== matterId) throw notFound()
      text = capText(draft.text)
      draftVersion = draft.version
      labels.push(draft.classification)
    } else {
      matterId = parseId(data.matterId)
      labels.push(parseClassification(data.classification))
      text = kind === "docx" ? readDocx(data) : readPaste(data)
    }
    const matterLabel = await loadMatterLabel(caller, matterId)
    labels.push(matterLabel)
    const profile = await loadStyleProfileForConsumer(caller.firmId, caller.clearanceLevel, "firm", null)
    if (profile) labels.push(profile.classification)
    const computed = maxClassification(...labels)
    if (!withinClearance(computed, caller.clearanceLevel)) throw notFound()
    audit.classification = computed
    const engine = runDeterministicCritique(text, documentTypeId, profile?.features.headingOrder)
    const critiqueId = draftCritiqueId(caller.firmId, randomUUID())
    audit.target = `${DRAFT_CRITIQUES}/${critiqueId}`
    const ref = critiques().doc(critiqueId)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, {
        firmId: caller.firmId,
        matterId,
        kind,
        draftId,
        draftVersion,
        documentTypeId,
        classification: computed,
        sourceText: text,
        appliedBody: text,
        gaps: engine.gaps,
        contentions: engine.contentions,
        suggestions: engine.suggestions,
        repetitions: engine.repetitions,
        inconsistencies: engine.inconsistencies,
        styleObservations: engine.styleObservations,
        readiness: engine.readiness,
        createdBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    const stored = (await ref.get()).data()
    if (!stored) throw new HttpError(503, "store_unavailable")
    return viewOf(critiqueId, stored, computed)
  },
}

export const getDraftCritiqueOp: FirmOperation<CritiqueView> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: DRAFT_CRITIQUES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const critiqueId = parseId(data.critiqueId)
    const loaded = await loadCritique(caller, critiqueId)
    audit.classification = loaded.label
    audit.target = `${DRAFT_CRITIQUES}/${critiqueId}`
    await audit.allow()
    return viewOf(critiqueId, loaded.row, loaded.label)
  },
}

export const resolveCritiqueSuggestionOp: FirmOperation<CritiqueView> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: DRAFT_CRITIQUES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const critiqueId = parseId(data.critiqueId)
    if (typeof data.suggestionId !== "string" || data.suggestionId === "") throw badQuery()
    const decision = data.decision
    if (decision !== "accept" && decision !== "dismiss") throw badQuery()
    const loaded = await loadCritique(caller, critiqueId)
    audit.classification = loaded.label
    audit.target = `${DRAFT_CRITIQUES}/${critiqueId}`
    if (loaded.row.kind === "draft") {
      const draftId = typeof loaded.row.draftId === "string" ? loaded.row.draftId : ""
      const liveVersion = await readDraftVersion(caller, draftId)
      const storedVersion = typeof loaded.row.draftVersion === "number" ? loaded.row.draftVersion : null
      if (storedVersion === null || liveVersion !== storedVersion) throw new HttpError(409, "draft_version_changed")
    }
    const ref = critiques().doc(critiqueId)
    let storedLabel = loaded.label
    await adminDb().runTransaction(async (tx) => {
      const fresh = (await tx.get(ref)).data()
      if (!fresh || fresh.firmId !== caller.firmId) throw notFound()
      const live = await foldLive(caller, fresh)
      if (!live) throw notFound()
      if (fresh.kind === "draft") {
        const draftId = typeof fresh.draftId === "string" ? fresh.draftId : ""
        const liveVersion = await readDraftVersion(caller, draftId)
        const storedVersion = typeof fresh.draftVersion === "number" ? fresh.draftVersion : null
        if (storedVersion === null || liveVersion !== storedVersion) throw new HttpError(409, "draft_version_changed")
      }
      const suggestions = asSuggestions(fresh.suggestions)
      const index = suggestions.findIndex((row) => row.suggestionId === data.suggestionId)
      if (index < 0) throw notFound()
      const current = suggestions[index]!
      if (current.status !== "open") throw new HttpError(409, "suggestion_already_resolved")
      const nextStatus: SuggestionStatus = decision === "accept" ? "accepted" : "dismissed"
      const nextSuggestions = suggestions.map((row, i) => (i === index ? { ...row, status: nextStatus } : row))
      let appliedBody = typeof fresh.appliedBody === "string" ? fresh.appliedBody : String(fresh.sourceText ?? "")
      if (decision === "accept") {
        appliedBody = `${appliedBody.trimEnd()}\n\n${current.text}\n`
      }
      storedLabel = neverLower(labelled(fresh.classification), live.label)
      await audit.stage(tx, "allow", "ok")
      tx.update(ref, {
        suggestions: nextSuggestions,
        appliedBody,
        classification: storedLabel,
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
    const stored = (await ref.get()).data()
    if (!stored) throw notFound()
    return viewOf(critiqueId, stored, storedLabel)
  },
}

export const exportCritiqueOp: FirmOperation<{
  critiqueId: string
  matterId: string
  classification: Classification
  format: ExportFormat
  filename: string
  mediaType: string
  bytesBase64: string
  verificationBanner: string
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: DRAFT_CRITIQUES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const critiqueId = parseId(data.critiqueId)
    const formatRaw = data.format
    if (formatRaw !== "docx" && formatRaw !== "pdf") throw new HttpError(400, "invalid_format")
    const loaded = await loadCritique(caller, critiqueId)
    audit.classification = loaded.label
    audit.target = `${DRAFT_CRITIQUES}/${critiqueId}`
    const applied = typeof loaded.row.appliedBody === "string" ? loaded.row.appliedBody : ""
    const title = `Draft critique ${critiqueId}`
    const body = `${ADVISORY_BANNER}\n\n${applied}`
    const exported = exportBytes(formatRaw, title, body)
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    return {
      critiqueId,
      matterId: loaded.row.matterId,
      classification: loaded.label,
      format: formatRaw,
      filename: `draft-critique-${critiqueId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      verificationBanner: ADVISORY_BANNER,
    }
  },
}
