/**
 * L11.2 access: live matter, membership, argument-set and version labels.
 * visibleArgumentSet is not enough: every linked matter's live label is folded.
 * Missing or unknown labels deny. Access refusals are 404.
 */

import { isClassification, type Classification } from "@/platform/p1/types"
import type { DocumentData } from "firebase-admin/firestore"
import type { ArgumentPoint, ArgumentPointKind, ArgumentPointStatus } from "@/services/d5-1/argumentDraft"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { activeCitationCorpus } from "../citationCorpus"
import { maxClassification } from "../knowledge/classify"
import {
  activeMember,
  loadMatterLabel,
  notFound,
  parseId,
  requireResearch,
  requireTargetMatter,
  storedLabel,
  visibleArgumentSet,
  withinClearance,
} from "../internalDiscovery/access"
import { loadSelectedSource, type TrialSelection } from "../../d7/trialAnalyzer/sources"
import type { StrategyContention } from "./types"

const SETS = "argument_sets"
const SET_VERSIONS = "argument_set_versions"
const KNOWN_KINDS: readonly ArgumentPointKind[] = ["main", "counter", "rebuttal", "cross_exam"]
const KNOWN_STATUS: readonly ArgumentPointStatus[] = ["suggested", "accepted", "edited", "rejected"]
const LIST_CAP = 80
const FAIL_CLOSED_LABEL: Classification = "privileged"

export { notFound, parseId, requireTargetMatter }

export function badBody(): HttpError {
  return new HttpError(400, "invalid_body")
}

export function badQuery(): HttpError {
  return new HttpError(400, "invalid_query")
}

export function mapAccessError(err: unknown): never {
  if (err instanceof HttpError && err.status === 503) throw err
  if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
  throw err
}

export function knownKind(value: unknown): ArgumentPointKind | null {
  return typeof value === "string" && (KNOWN_KINDS as readonly string[]).includes(value) ? (value as ArgumentPointKind) : null
}

export function knownStatus(value: unknown): ArgumentPointStatus | null {
  return typeof value === "string" && (KNOWN_STATUS as readonly string[]).includes(value)
    ? (value as ArgumentPointStatus)
    : null
}

function matterIdsOf(row: DocumentData): string[] {
  if (!Array.isArray(row.matterIds)) return []
  return row.matterIds.filter((id): id is string => typeof id === "string" && isSafeDocId(id))
}

async function liveCitationLabel(caller: Caller, corpusId: string): Promise<Classification> {
  let detail
  try {
    detail = await activeCitationCorpus().get({ id: corpusId })
  } catch (err) {
    if (err instanceof CorpusUnavailableError) throw new HttpError(503, "corpus_unavailable")
    mapAccessError(err)
  }
  if (detail === null) throw notFound()
  const label = isClassification(detail.classification) ? detail.classification : FAIL_CLOSED_LABEL
  if (!withinClearance(label, caller.clearanceLevel)) throw notFound()
  return label
}

async function liveCitationLabels(caller: Caller, points: readonly ArgumentPoint[]): Promise<Classification[]> {
  const labels: Classification[] = []
  for (const point of points) {
    for (const auth of point.authorities) {
      labels.push(await liveCitationLabel(caller, auth.corpusId))
    }
  }
  return labels
}

async function liveLinkedMatterLabels(caller: Caller, matterIds: readonly string[]): Promise<Classification[]> {
  const labels: Classification[] = []
  for (const matterId of matterIds) {
    const snap = await adminDb().collection("matters").doc(matterId).get()
    const data = snap.data()
    if (!data || data.firmId !== caller.firmId) throw notFound()
    if (data.deleted === true || data.tombstoned === true || data.status === "deleted") throw notFound()
    if (!isKnownClassification(data.classification)) throw notFound()
    if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
    labels.push(data.classification)
  }
  return labels
}

export function parseStoredPoints(raw: unknown): ArgumentPoint[] {
  if (!Array.isArray(raw)) throw notFound()
  const out: ArgumentPoint[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") throw notFound()
    const p = row as Record<string, unknown>
    if (typeof p.pointId !== "string" || !isSafeDocId(p.pointId)) throw notFound()
    if (typeof p.heading !== "string" || typeof p.body !== "string") throw notFound()
    const kind = knownKind(p.kind)
    const status = knownStatus(p.status)
    if (kind === null || status === null) throw notFound()
    const authorities = Array.isArray(p.authorities)
      ? p.authorities.flatMap((auth) => {
          if (auth === null || typeof auth !== "object") return []
          const rec = auth as Record<string, unknown>
          if (typeof rec.corpusId !== "string" || rec.corpusId === "") return []
          return [
            {
              corpusId: rec.corpusId,
              citation: typeof rec.citation === "string" ? rec.citation : null,
              locator: typeof rec.locator === "string" ? rec.locator : rec.corpusId,
              treatment: "VERIFIED" as const,
              treatmentAlert: rec.treatmentAlert === true,
            },
          ]
        })
      : []
    out.push({
      pointId: p.pointId,
      kind,
      heading: p.heading,
      body: p.body,
      statutoryBasis: typeof p.statutoryBasis === "string" ? p.statutoryBasis : null,
      authorities,
      anticipatedJudicialResponse: typeof p.anticipatedJudicialResponse === "string" ? p.anticipatedJudicialResponse : null,
      status,
      requiresVerification: true,
      linkedPointId: typeof p.linkedPointId === "string" ? p.linkedPointId : null,
    })
  }
  return out
}

export type LoadedStrategySet = {
  setId: string
  noteId: string
  proposition: string
  currentVersion: number
  classification: Classification
  matterIds: string[]
  points: ArgumentPoint[]
}

export async function loadStrategySet(caller: Caller, matterId: string, setId: string): Promise<LoadedStrategySet> {
  await requireResearch(caller, matterId)
  const snap = await adminDb().collection(SETS).doc(setId).get()
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId) throw notFound()
  if (!(await visibleArgumentSet(caller, row))) throw notFound()
  const matterIds = matterIdsOf(row)
  if (!matterIds.includes(matterId)) throw notFound()
  const stored = storedLabel(row)
  const maxCit = isKnownClassification(row.maxCitationClassification) ? row.maxCitationClassification : null
  if (stored === null || maxCit === null) throw notFound()
  const version = typeof row.currentVersion === "number" && Number.isInteger(row.currentVersion) ? row.currentVersion : 0
  if (version < 1) throw notFound()
  const vSnap = await adminDb().collection(SET_VERSIONS).doc(`${setId}_${version}`).get()
  const vRow = vSnap.data()
  if (!vRow || vRow.firmId !== caller.firmId || vRow.setId !== setId) throw notFound()
  const versionLabel = storedLabel(vRow)
  const versionCit = isKnownClassification(vRow.maxCitationClassification) ? vRow.maxCitationClassification : null
  if (versionLabel === null || versionCit === null) throw notFound()
  const linked = await liveLinkedMatterLabels(caller, matterIds)
  const points = parseStoredPoints(vRow.points ?? row.points)
  const citations = await liveCitationLabels(caller, points)
  const classification = maxClassification(stored, maxCit, versionLabel, versionCit, ...linked, ...citations)
  if (!withinClearance(classification, caller.clearanceLevel)) throw notFound()
  return {
    setId,
    noteId: typeof row.noteId === "string" ? row.noteId : "",
    proposition: typeof row.proposition === "string" ? row.proposition : "",
    currentVersion: version,
    classification,
    matterIds,
    points,
  }
}

export async function listVisibleSets(caller: Caller, matterId: string): Promise<LoadedStrategySet[]> {
  await requireTargetMatter(caller, matterId)
  const snap = await adminDb()
    .collection(SETS)
    .where("firmId", "==", caller.firmId)
    .orderBy("updatedAt", "desc")
    .limit(LIST_CAP)
    .get()
  const out: LoadedStrategySet[] = []
  for (const doc of snap.docs) {
    const row = doc.data()
    const matterIds = matterIdsOf(row)
    if (!matterIds.includes(matterId)) continue
    try {
      out.push(await loadStrategySet(caller, matterId, doc.id))
    } catch (err) {
      if (err instanceof HttpError && err.status === 503) throw err
      // Hidden or unlabelled sets are omitted, not leaked.
    }
  }
  return out
}

export async function loadRecordSources(
  caller: Caller,
  matterId: string,
  selections: TrialSelection[]
): Promise<Array<{ kind: string; id: string; title: string; text: string; classification: Classification }>> {
  const out: Array<{ kind: string; id: string; title: string; text: string; classification: Classification }> = []
  for (const selection of selections) {
    try {
      const loaded = await loadSelectedSource(caller, matterId, selection)
      const text = loaded.readable?.text ?? ""
      out.push({
        kind: loaded.kind,
        id: loaded.id,
        title: loaded.title,
        text,
        classification: loaded.classification,
      })
    } catch (err) {
      mapAccessError(err)
    }
  }
  return out
}

export function toContentions(points: ArgumentPoint[]): StrategyContention[] {
  return points
    .filter((point) => point.status !== "rejected")
    .map((point) => ({
      pointId: point.pointId,
      kind: point.kind,
      heading: point.heading,
      body: point.body,
      status: point.status,
      authorities: point.authorities.map((auth) => ({
        corpusId: auth.corpusId,
        citation: auth.citation,
        locator: auth.locator,
      })),
      linkedPointId: point.linkedPointId,
      lawyerAdded: false,
    }))
}

export async function assertActiveTarget(caller: Caller, matterId: string): Promise<Classification> {
  const label = await requireTargetMatter(caller, matterId)
  if (!(await activeMember(caller, matterId))) throw notFound()
  await loadMatterLabel(caller, matterId)
  return label
}
