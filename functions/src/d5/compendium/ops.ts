/**
 * Module 20 Compendium & Note HTTP ops (spec 1501–1503, L19.10 exportNote).
 * Assembles a classified matter artefact from a research note and citation pins.
 * Download-only. No court transmission.
 */
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { exportBytes, type ExportFormat } from "../../d4/contractMaker/exportBinary"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import type { Data, FirmOperation } from "../../p5/common"
import { isKnownClassification } from "../../p5/classification"
import { activeCitationCorpus, type CitationCorpus } from "../citationCorpus"
import { loadMatterLabel, notFound, parseId, withinClearance } from "./access"
import {
  corpusExtract,
  emptyNote,
  groundAuthority,
  isCorpusResolved,
  markNoteProse,
  maxClassification,
  mergeAuthorities,
  neverLower,
  renderCompendiumBody,
  REQUIRES_VERIFICATION,
  resolvedCitations,
  treatmentFlag,
  unresolvableRowLabel,
} from "./assemble"
import { compendiumId, compendiumVersionId } from "./ids"
import {
  COMPENDIUMS,
  COMPENDIUM_VERSIONS,
  type CompendiumAuthority,
  type CompendiumNote,
  type CompendiumView,
  type CompendiumVersionView,
} from "./types"

const PIN_READ = 100
const VERSION_CAP = 40

async function useCorpus<T>(fn: (corpus: CitationCorpus) => Promise<T>): Promise<T | null> {
  try {
    return await fn(activeCitationCorpus())
  } catch (err) {
    if (err instanceof HttpError) throw err
    if (err instanceof CorpusUnavailableError) return null
    throw err
  }
}

function iso(value: unknown): string | null {
  return value instanceof Timestamp ? value.toDate().toISOString() : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null
}

function citationBare(value: string | null): string | null {
  if (value == null) return null
  const stripped = value.replaceAll(REQUIRES_VERIFICATION, "").replace(/\s+/g, " ").trim()
  return stripped === "" ? null : stripped
}

async function loadNote(callerFirm: string, noteId: string, matterId: string): Promise<DocumentData> {
  const snap = await adminDb().collection("research_notes").doc(noteId).get()
  const row = snap.data()
  if (!row || row.firmId !== callerFirm) throw notFound()
  const matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((id): id is string => typeof id === "string") : []
  if (!matterIds.includes(matterId)) throw notFound()
  if (!isKnownClassification(row.classification)) throw notFound()
  return row
}

function noteAuthorities(note: DocumentData, callerClearance: Classification): CompendiumAuthority[] {
  const rows = Array.isArray(note.citationsInForce) ? note.citationsInForce : []
  const out: CompendiumAuthority[] = []
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue
    const rec = row as Record<string, unknown>
    const citation = stringOrNull(rec.citation)
    const locator = stringOrNull(rec.locator)
    if (!citation) continue
    const label = isKnownClassification(rec.classification) ? rec.classification : isKnownClassification(note.classification) ? note.classification : null
    if (label === null || !withinClearance(label, callerClearance)) continue
    const corpusId = stringOrNull(rec.corpusId)
    const treatment = stringOrNull(rec.treatment) ?? "OK"
    out.push({
      order: 0,
      source: "research_note",
      corpusId,
      citation,
      court: null,
      decisionDate: null,
      treatment,
      treatmentFlag: treatmentFlag(treatment),
      locator: locator ?? "",
      extract: null,
      classification: label,
    })
  }
  return out
}

function noteBody(note: DocumentData): CompendiumNote {
  const proposition = typeof note.proposition === "string" ? note.proposition : ""
  const body = emptyNote(proposition)
  body.area = stringOrNull(note.area)
  body.forum = stringOrNull(note.forum)
  body.asAtDate = stringOrNull(note.asAtDate)
  body.settledPosition = stringOrNull(note.settledPosition)
  body.split = stringOrNull(note.split)
  body.qualifications = stringOrNull(note.qualifications)
  body.leadingAuthority = stringOrNull(note.leadingAuthority)
  const statutes = Array.isArray(note.statutes) ? note.statutes : []
  for (const row of statutes) {
    if (row === null || typeof row !== "object") continue
    const rec = row as Record<string, unknown>
    const reference = stringOrNull(rec.reference) ?? stringOrNull(rec.section) ?? stringOrNull(rec.citation)
    if (!reference) continue
    body.statutes.push({
      reference,
      asAtEdition: stringOrNull(rec.asAtEdition) ?? stringOrNull(rec.edition),
      corpusId: stringOrNull(rec.corpusId),
      line: stringOrNull(rec.line) ?? stringOrNull(rec.ratioLine),
    })
  }
  const removed = Array.isArray(note.removed) ? note.removed : []
  for (const row of removed) {
    if (row === null || typeof row !== "object") continue
    const rec = row as Record<string, unknown>
    const citation = stringOrNull(rec.citation)
    if (!citation) continue
    body.removed.push({
      citation,
      reason: stringOrNull(rec.reason),
      classification: isKnownClassification(rec.classification) ? rec.classification : null,
      corpusId: stringOrNull(rec.corpusId),
    })
  }
  const limitations = Array.isArray(note.limitations) ? note.limitations : []
  for (const item of limitations) {
    if (typeof item === "string" && item.trim() !== "") body.limitations.push(item)
  }
  return body
}

async function pinAuthorities(
  callerFirm: string,
  matterId: string,
  callerClearance: Classification
): Promise<CompendiumAuthority[]> {
  const snap = await adminDb()
    .collection("citation_pins")
    .where("firmId", "==", callerFirm)
    .where("matterId", "==", matterId)
    .limit(PIN_READ)
    .get()
  const out: CompendiumAuthority[] = []
  for (const doc of snap.docs) {
    const data = doc.data()
    if (data.firmId !== callerFirm) continue
    if (!isKnownClassification(data.classification)) continue
    if (!withinClearance(data.classification, callerClearance)) continue // m20-pin-clearance
    const citation = stringOrNull(data.citation)
    if (!citation) continue
    const judgmentId = stringOrNull(data.judgmentId)
    const treatment = stringOrNull(data.treatment) ?? "OK"
    out.push({
      order: 0,
      source: "citation_pin",
      corpusId: judgmentId,
      citation,
      court: null,
      decisionDate: null,
      treatment,
      treatmentFlag: treatmentFlag(treatment),
      locator: judgmentId ? citation : "",
      extract: null,
      classification: data.classification,
    })
  }
  return out
}

async function enrichFromCorpus(
  row: CompendiumAuthority,
  callerClearance: Classification,
  priorMax: Classification | null
): Promise<CompendiumAuthority> {
  const key = row.corpusId ? { id: row.corpusId } : { citation: row.citation }
  const detail = await useCorpus((corpus) => corpus.get(key))
  if (detail === null) {
    return groundAuthority({
      ...row,
      corpusId: null,
      extract: null,
      classification: unresolvableRowLabel(priorMax ?? row.classification),
    })
  }
  if (!withinClearance(detail.classification, callerClearance)) {
    return groundAuthority({ ...row, classification: maxClassification(row.classification, detail.classification) })
  }
  return groundAuthority({
    ...row,
    corpusId: row.corpusId ?? detail.id,
    citation: row.citation || detail.citation,
    court: detail.court,
    decisionDate: detail.decisionDate,
    treatment: detail.treatment ?? row.treatment,
    treatmentFlag: treatmentFlag(detail.treatment ?? row.treatment),
    locator: row.locator || detail.citation,
    extract: corpusExtract(detail.headnotes, detail.summary, detail.fullText),
    classification: maxClassification(row.classification, detail.classification),
  })
}

function requireClearedCompendium(data: DocumentData, caller: Caller): void {
  if (!isKnownClassification(data.classification)) throw notFound()
  if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  const hasAuthorities = Array.isArray(data.authorities) && data.authorities.length > 0
  const maxCit = data.maxCitationClassification
  if (hasAuthorities && !isKnownClassification(maxCit)) throw notFound() // m20-require-max
  if (isKnownClassification(maxCit) && !withinClearance(maxCit, caller.clearanceLevel)) throw notFound()
}

function viewFromRow(id: string, data: DocumentData): CompendiumView {
  const raw = Array.isArray(data.authorities) ? (data.authorities as CompendiumAuthority[]) : []
  const authorities = raw.map((row) => groundAuthority(row))
  const note = data.note && typeof data.note === "object" ? (data.note as CompendiumNote) : emptyNote("")
  return {
    compendiumId: id,
    matterId: typeof data.matterId === "string" ? data.matterId : "",
    noteId: typeof data.noteId === "string" ? data.noteId : "",
    classification: data.classification as Classification,
    version: typeof data.currentVersion === "number" ? data.currentVersion : 1,
    authorities,
    note: markNoteProse(note, resolvedCitations(authorities)),
    filed: false,
    transmitted: false,
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdAt: iso(data.createdAt),
    updatedAt: iso(data.updatedAt),
  }
}

async function liveAuthorities(rows: CompendiumAuthority[], caller: Caller): Promise<CompendiumAuthority[]> {
  const out: CompendiumAuthority[] = []
  for (const row of rows) {
    let next = row
    if (isCorpusResolved(row) && row.corpusId) {
      const detail = await useCorpus((corpus) => corpus.get({ id: row.corpusId as string }))
      if (detail === null) {
        next = groundAuthority({
          ...row,
          corpusId: null,
          classification: unresolvableRowLabel(row.classification),
        })
      } else {
        const liveClass = isKnownClassification(detail.classification)
          ? maxClassification(row.classification, detail.classification)
          : row.classification
        next = {
          ...row,
          classification: liveClass,
          court: detail.court ?? row.court,
          decisionDate: detail.decisionDate ?? row.decisionDate,
          treatment: detail.treatment ?? row.treatment,
          treatmentFlag: treatmentFlag(detail.treatment ?? row.treatment),
          extract: row.extract ?? corpusExtract(detail.headnotes, detail.summary, detail.fullText),
        }
      }
    } else {
      next = groundAuthority(row)
    }
    if (!withinClearance(next.classification, caller.clearanceLevel)) throw notFound()
    out.push(next)
  }
  return out
}

async function liveRowLabel(rec: { classification?: unknown; corpusId?: unknown; citation?: unknown }): Promise<Classification | null> {
  const stored = isKnownClassification(rec.classification) ? rec.classification : null
  const corpusId = stringOrNull(rec.corpusId)
  const citation = citationBare(stringOrNull(rec.citation)) // m20-strip-marker
  let live: Classification | null = null
  if (corpusId || citation) {
    const detail = await useCorpus((corpus) => corpus.get(corpusId ? { id: corpusId } : { citation: citation as string }))
    if (detail !== null && isKnownClassification(detail.classification)) live = detail.classification
    else live = unresolvableRowLabel(stored) // m20-removed-unresolved
  } else {
    live = unresolvableRowLabel(stored)
  }
  if (live && stored) return maxClassification(stored, live)
  if (live) return live // m20-removed-bare
  return stored
}

async function liveRemovedRows(rows: CompendiumNote["removed"], caller: Caller): Promise<CompendiumNote["removed"]> {
  const out: CompendiumNote["removed"] = []
  for (const row of rows) {
    const label = await liveRowLabel(row)
    if (label && !withinClearance(label, caller.clearanceLevel)) continue // m20-removed-live
    out.push(row)
  }
  return out
}

async function presentCompendium(id: string, data: DocumentData, caller: Caller): Promise<CompendiumView> {
  const view = viewFromRow(id, data)
  const authorities = await liveAuthorities(view.authorities, caller)
  const removed = await liveRemovedRows(view.note.removed, caller)
  return { ...view, authorities, note: markNoteProse({ ...view.note, removed }, resolvedCitations(authorities)) }
}

async function loadCompendium(caller: Caller, id: string): Promise<{ id: string; data: DocumentData }> {
  const snap = await adminDb().collection(COMPENDIUMS).doc(id).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId) throw notFound()
  if (!isKnownClassification(data.classification)) throw notFound()
  if (typeof data.matterId !== "string") throw notFound()
  await loadMatterLabel(caller, data.matterId)
  return { id, data }
}

async function citationRowLabels(note: DocumentData, priorMax: Classification | null): Promise<Classification[]> {
  const labels: Classification[] = []
  for (const list of [note.citationsInForce, note.removed]) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      if (row === null || typeof row !== "object") continue
      const rec = row as Record<string, unknown>
      const stored = isKnownClassification(rec.classification) ? rec.classification : null
      const corpusId = stringOrNull(rec.corpusId)
      const citation = citationBare(stringOrNull(rec.citation))
      let live: Classification | null = null
      if (corpusId || citation) {
        const detail = await useCorpus((corpus) => corpus.get(corpusId ? { id: corpusId } : { citation: citation as string }))
        if (detail !== null && isKnownClassification(detail.classification)) live = detail.classification
        else live = unresolvableRowLabel(priorMax ?? stored)
      } else {
        live = unresolvableRowLabel(priorMax ?? stored)
      }
      if (live && stored) labels.push(maxClassification(stored, live))
      else if (live) labels.push(live)
      else if (stored) labels.push(stored)
      else labels.push(unresolvableRowLabel(priorMax))
    }
  }
  return labels
}

function parseFormat(value: unknown): ExportFormat {
  if (value !== "docx" && value !== "pdf") throw new HttpError(400, "invalid_format")
  return value
}

function resolveCompendiumId(data: Data, firmId: string): { id: string; matterId: string; noteId: string } {
  const matterId = parseId(data.matterId)
  const noteId = parseId(data.noteId)
  const id = typeof data.compendiumId === "string" && data.compendiumId !== "" ? parseId(data.compendiumId) : compendiumId(firmId, matterId, noteId)
  return { id, matterId, noteId }
}

export const generateCompendiumOp: FirmOperation<{
  compendiumId: string
  matterId: string
  noteId: string
  version: number
  classification: Classification
  filed: false
  transmitted: false
  authorities: CompendiumAuthority[]
  note: CompendiumNote
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId)
    const noteId = parseId(data.noteId)
    const matterLabel = await loadMatterLabel(caller, matterId)
    const note = await loadNote(caller.firmId, noteId, matterId)
    if (!withinClearance(note.classification as Classification, caller.clearanceLevel)) throw notFound()
    const maxCit = isKnownClassification(note.maxCitationClassification) ? note.maxCitationClassification : null
    if (maxCit !== null && !withinClearance(maxCit, caller.clearanceLevel)) throw notFound()
    const id = compendiumId(caller.firmId, matterId, noteId)
    audit.target = `${COMPENDIUMS}/${id}`
    const ref = adminDb().collection(COMPENDIUMS).doc(id)
    const existingSnap = await ref.get()
    const prior = existingSnap.data()
    if (prior && (prior.firmId !== caller.firmId || prior.matterId !== matterId || prior.noteId !== noteId)) throw notFound()
    const priorClass = prior && isKnownClassification(prior.classification) ? prior.classification : null
    const priorMaxCit =
      prior && isKnownClassification(prior.maxCitationClassification) ? prior.maxCitationClassification : priorClass
    const fromNote = noteAuthorities(note, caller.clearanceLevel)
    const fromPins = await pinAuthorities(caller.firmId, matterId, caller.clearanceLevel)
    const merged = mergeAuthorities(fromNote, fromPins)
    const enriched: CompendiumAuthority[] = []
    for (const row of merged) {
      enriched.push(await enrichFromCorpus(row, caller.clearanceLevel, priorMaxCit))
    }
    const labels: Classification[] = [matterLabel, note.classification as Classification]
    if (maxCit) labels.push(maxCit)
    for (const row of enriched) labels.push(row.classification)
    labels.push(...(await citationRowLabels(note, priorMaxCit)))
    const computed = maxClassification(...labels)
    const writtenNote = markNoteProse(noteBody(note), resolvedCitations(enriched))
    if (enriched[0] && !writtenNote.leadingAuthority) {
      writtenNote.leadingAuthority = isCorpusResolved(enriched[0])
        ? enriched[0].citation
        : `${enriched[0].citation} ${REQUIRES_VERIFICATION}`
    }
    let version = 1
    let storedClass = computed
    await adminDb().runTransaction(async (tx) => {
      const fresh = await tx.get(ref)
      const live = fresh.data()
      if (live) {
        if (live.firmId !== caller.firmId || live.matterId !== matterId || live.noteId !== noteId) throw notFound()
        if (!isKnownClassification(live.classification)) throw notFound()
        const liveMax = isKnownClassification(live.maxCitationClassification)
          ? live.maxCitationClassification
          : live.classification
        storedClass = neverLower(neverLower(live.classification, liveMax), computed) // m20-never-lower
        version = (typeof live.currentVersion === "number" ? live.currentVersion : 1) + 1
      }
      if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()
      audit.classification = storedClass
      await audit.stage(tx, "allow", "ok")
      const createdBy = live && typeof live.createdBy === "string" ? live.createdBy : caller.uid
      const createdAt = live?.createdAt ?? FieldValue.serverTimestamp()
      const row = {
        firmId: caller.firmId,
        matterId,
        noteId,
        classification: storedClass,
        maxCitationClassification: storedClass,
        currentVersion: version,
        authorities: enriched,
        note: writtenNote,
        filed: false,
        transmitted: false,
        createdBy,
        createdAt,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: caller.uid,
      }
      tx.set(ref, row)
      tx.create(adminDb().collection(COMPENDIUM_VERSIONS).doc(compendiumVersionId(id, version)), {
        firmId: caller.firmId,
        compendiumId: id,
        matterId,
        noteId,
        version,
        author: caller.uid,
        classification: storedClass,
        maxCitationClassification: storedClass,
        changedFields: ["authorities", "note"],
        authorities: enriched,
        note: writtenNote,
        createdAt: FieldValue.serverTimestamp(),
      })
    })
    audit.committed()
    return {
      compendiumId: id,
      matterId,
      noteId,
      version,
      classification: storedClass,
      filed: false,
      transmitted: false,
      authorities: enriched.map((row) => groundAuthority(row)),
      note: writtenNote,
    }
  },
}

export const getCompendiumOp: FirmOperation<CompendiumView> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const { id, matterId } = resolveCompendiumId(data, caller.firmId)
    await loadMatterLabel(caller, matterId)
    const loaded = await loadCompendium(caller, id)
    if (loaded.data.matterId !== matterId) throw notFound()
    requireClearedCompendium(loaded.data, caller) // m20-clearance-get
    audit.target = `${COMPENDIUMS}/${id}`
    audit.classification = loaded.data.classification as Classification
    await audit.allow()
    return presentCompendium(id, loaded.data, caller)
  },
}

export const listCompendiumVersionsOp: FirmOperation<{ items: CompendiumVersionView[] }> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const { id, matterId } = resolveCompendiumId(data, caller.firmId)
    await loadMatterLabel(caller, matterId)
    const loaded = await loadCompendium(caller, id)
    if (loaded.data.matterId !== matterId) throw notFound()
    requireClearedCompendium(loaded.data, caller) // m20-clearance-list
    const parentAuth = Array.isArray(loaded.data.authorities)
      ? (loaded.data.authorities as CompendiumAuthority[]).map(groundAuthority)
      : []
    await liveAuthorities(parentAuth, caller) // m20-list-live-auth
    audit.target = `${COMPENDIUMS}/${id}`
    const current = typeof loaded.data.currentVersion === "number" ? loaded.data.currentVersion : 1
    const items: CompendiumVersionView[] = []
    const last = Math.min(current, VERSION_CAP)
    for (let version = 1; version <= last; version++) {
      const snap = await adminDb().collection(COMPENDIUM_VERSIONS).doc(compendiumVersionId(id, version)).get()
      const row = snap.data()
      if (!row || row.firmId !== caller.firmId) continue
      if (!isKnownClassification(row.classification) || !withinClearance(row.classification, caller.clearanceLevel)) continue // m20-clearance-list-row
      if (isKnownClassification(row.maxCitationClassification) && !withinClearance(row.maxCitationClassification, caller.clearanceLevel)) continue // m20-clearance-list-row-max
      if (Array.isArray(row.authorities) && row.authorities.length > 0 && !isKnownClassification(row.maxCitationClassification)) continue // m20-list-row-max
      const versionAuth = Array.isArray(row.authorities) ? (row.authorities as CompendiumAuthority[]).map(groundAuthority) : []
      try {
        await liveAuthorities(versionAuth, caller) // m20-list-row-live-auth
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) continue
        throw err
      }
      const versionNote = row.note && typeof row.note === "object" ? (row.note as CompendiumNote) : null
      if (versionNote) {
        const kept = await liveRemovedRows(Array.isArray(versionNote.removed) ? versionNote.removed : [], caller)
        if (kept.length !== (Array.isArray(versionNote.removed) ? versionNote.removed.length : 0)) continue // m20-removed-live
      }
      items.push({
        version,
        author: typeof row.author === "string" ? row.author : "",
        classification: row.classification,
        createdAt: iso(row.createdAt),
        changedFields: Array.isArray(row.changedFields) ? row.changedFields.filter((f): f is string => typeof f === "string") : [],
      })
    }
    await audit.allow()
    return { items }
  },
}

export const exportCompendiumOp: FirmOperation<{
  filename: string
  mediaType: string
  bytesBase64: string
  format: ExportFormat
  filed: false
  transmitted: false
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const { id, matterId } = resolveCompendiumId(data, caller.firmId)
    const format = parseFormat(data.format)
    await loadMatterLabel(caller, matterId)
    const loaded = await loadCompendium(caller, id)
    if (loaded.data.matterId !== matterId) throw notFound()
    requireClearedCompendium(loaded.data, caller) // m20-clearance-export
    audit.target = `${COMPENDIUMS}/${id}`
    audit.classification = loaded.data.classification as Classification
    const view = await presentCompendium(id, loaded.data, caller) // m20-export-present
    const title = `Research Compendium — ${view.note.proposition || view.compendiumId}`
    const body = [
      renderCompendiumBody(title, view.note, view.authorities),
      "",
      `Classification: ${view.classification}`,
      `Version: ${view.version}`,
      `As-at: ${view.note.asAtDate ?? "unspecified"}`,
      "House typeface Times New Roman 12/14 on A4 at 1.5 spacing is [REQUIRES VERIFICATION]; this file uses the existing docket export bytes.",
    ].join("\n")
    const exported = exportBytes(format, title, body)
    await audit.allow()
    return {
      filename: `${id}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      format,
      filed: false,
      transmitted: false,
    }
  },
}
