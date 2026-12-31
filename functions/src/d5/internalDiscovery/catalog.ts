import { FieldPath, type DocumentData, type Query, type QueryDocumentSnapshot } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../../d4/drafts"
import type { Caller } from "../../p5/auth"
import { isSafeDocId } from "../../p5/common"
import { COMPENDIUMS } from "../compendium/types"
import { refuseArtifactExistenceLeak } from "./errors"
import {
  type LabelCache,
  effectiveDraftLabel,
  foldMatterLabels,
  noteMatterIds,
  pickSourceMatter,
  storedLabel,
  updatedMs,
  visibleArgumentSet,
  visibleCompendium,
  visibleDraft,
  visibleResearchNote,
  withinClearance,
} from "./access"
import {
  argumentSetText,
  compendiumText,
  excerptAroundTerms,
  researchNoteText,
  scoreTerms,
  titleFor,
} from "./text"
import { maxClassification } from "../knowledge/classify"
import { MAX_HITS, MAX_SCAN_DOCS, SCAN_PAGE, type ArtifactType, type InternalHit } from "./types"

const NOTES = "research_notes"
const SETS = "argument_sets"
const DRAFTS = "drafts"

type Candidate = InternalHit & { updatedMs: number }

export type ScanResult = {
  hits: InternalHit[]
  truncated: boolean
  scanned: number
}

async function draftBody(caller: Caller, draftId: string, version: number): Promise<string> {
  if (!isSafeDocId(draftId) || !Number.isFinite(version)) return ""
  const row = (await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()).data()
  if (!row || row.firmId !== caller.firmId) return ""
  const label = storedLabel(row)
  if (label === null || !withinClearance(label, caller.clearanceLevel)) return ""
  return typeof row.body === "string" ? row.body : ""
}

async function collectFromQuery(
  caller: Caller,
  targetMatterId: string,
  terms: readonly string[],
  typeFilter: Set<ArtifactType> | null,
  cache: LabelCache,
  query: Query,
  kind: ArtifactType,
  textOf: (id: string, row: DocumentData) => string | Promise<string>,
  matterIdsOf: (row: DocumentData) => string[],
  visible: (row: DocumentData) => Promise<boolean>,
  labelOf: (id: string, row: DocumentData) => Promise<Classification | null>
): Promise<{ items: Candidate[]; scanned: number; truncated: boolean }> {
  const items: Candidate[] = []
  let scanned = 0
  let truncated = false
  let after: QueryDocumentSnapshot | null = null
  for (let page = 0; page < 6 && scanned < MAX_SCAN_DOCS; page += 1) {
    let q = query.orderBy("updatedAt", "desc").orderBy(FieldPath.documentId(), "desc")
    if (after) q = q.startAfter(after.get("updatedAt"), after.id)
    const snap = await q.limit(SCAN_PAGE).get()
    if (snap.empty) break
    for (const doc of snap.docs) {
      scanned += 1
      if (scanned > MAX_SCAN_DOCS) {
        truncated = true
        break
      }
      const row = doc.data()
      if (!(await visible(row))) continue
      const matterIds = matterIdsOf(row)
      const sourceMatterId = pickSourceMatter(row, matterIds, targetMatterId)
      if (sourceMatterId === null) continue
      const label = await labelOf(doc.id, row)
      if (label === null || !withinClearance(label, caller.clearanceLevel)) continue
      const rawText = await textOf(doc.id, row)
      const score = scoreTerms(rawText, terms)
      if (score === 0) continue
      items.push({
        artifactType: kind,
        artifactId: doc.id,
        matterId: sourceMatterId,
        sourceMatterId,
        title: titleFor(kind, row, doc.id),
        excerpt: excerptAroundTerms(rawText, terms),
        score,
        classification: label,
        version: typeof row.currentVersion === "number" ? row.currentVersion : null,
        updatedMs: updatedMs(row),
      })
    }
    if (truncated || snap.size < SCAN_PAGE) break
    after = snap.docs[snap.docs.length - 1] ?? null
  }
  return { items, scanned, truncated }
}

export async function scanInternalCatalog(
  caller: Caller,
  targetMatterId: string,
  terms: readonly string[],
  types: readonly ArtifactType[] | null,
  matterIdsForDrafts: readonly string[]
): Promise<ScanResult> {
  const typeFilter = types === null ? null : new Set(types)
  const cache: LabelCache = new Map()
  const merged: Candidate[] = []
  let scanned = 0
  let truncated = false

  const want = (t: ArtifactType) => typeFilter === null || typeFilter.has(t)

  if (want("research_note")) {
    const base = adminDb().collection(NOTES).where("firmId", "==", caller.firmId)
    const out = await collectFromQuery(
      caller,
      targetMatterId,
      terms,
      typeFilter,
      cache,
      base,
      "research_note",
      async (_id, row) => researchNoteText(row),
      (row) => noteMatterIds(row),
      (row) => visibleResearchNote(caller, row),
      async (_id, row) => foldMatterLabels(caller, noteMatterIds(row), storedLabel(row), cache)
    )
    merged.push(...out.items)
    scanned += out.scanned
    truncated = truncated || out.truncated
  }

  if (want("argument_set")) {
    const base = adminDb().collection(SETS).where("firmId", "==", caller.firmId)
    const out = await collectFromQuery(
      caller,
      targetMatterId,
      terms,
      typeFilter,
      cache,
      base,
      "argument_set",
      async (_id, row) => argumentSetText(row),
      (row) =>
        Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string" && isSafeDocId(m)) : [],
      (row) => visibleArgumentSet(caller, row),
      async (_id, row) => {
        const matterIds = Array.isArray(row.matterIds)
          ? row.matterIds.filter((m): m is string => typeof m === "string" && isSafeDocId(m))
          : []
        const stored = storedLabel(row)
        if (stored === null) return null
        const maxCit =
          row.maxCitationClassification && typeof row.maxCitationClassification === "string"
            ? storedLabel({ classification: row.maxCitationClassification })
            : stored
        const merged = maxCit !== null ? maxClassification(stored, maxCit) : stored
        return foldMatterLabels(caller, matterIds, merged, cache)
      }
    )
    merged.push(...out.items)
    scanned += out.scanned
    truncated = truncated || out.truncated
  }

  if (want("compendium")) {
    const base = adminDb().collection(COMPENDIUMS).where("firmId", "==", caller.firmId)
    const out = await collectFromQuery(
      caller,
      targetMatterId,
      terms,
      typeFilter,
      cache,
      base,
      "compendium",
      async (_id, row) => compendiumText(row),
      (row) => (typeof row.matterId === "string" && isSafeDocId(row.matterId) ? [row.matterId] : []),
      (row) => visibleCompendium(caller, row),
      async (_id, row) =>
        typeof row.matterId === "string" ? foldMatterLabels(caller, [row.matterId], storedLabel(row), cache) : null
    )
    merged.push(...out.items)
    scanned += out.scanned
    truncated = truncated || out.truncated
  }

  if (want("draft")) {
    for (const matterId of matterIdsForDrafts) {
      if (scanned >= MAX_SCAN_DOCS) {
        truncated = true
        break
      }
      const base = adminDb().collection(DRAFTS).where("firmId", "==", caller.firmId).where("matterId", "==", matterId)
      const out = await collectFromQuery(
        caller,
        targetMatterId,
        terms,
        typeFilter,
        cache,
        base,
        "draft",
        async (id, row) => {
          const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
          return draftBody(caller, id, version)
        },
        (row) => (typeof row.matterId === "string" ? [row.matterId] : []),
        (row) => visibleDraft(caller, row),
        (id, row) => effectiveDraftLabel(caller, id, row, cache)
      )
      merged.push(...out.items)
      scanned += out.scanned
      truncated = truncated || out.truncated
    }
  }

  merged.sort((a, b) => b.score - a.score || b.updatedMs - a.updatedMs || a.artifactId.localeCompare(b.artifactId))
  const hits = merged.slice(0, MAX_HITS).map(({ updatedMs: _u, ...hit }) => hit)
  return { hits, truncated, scanned }
}

export async function loadArtifactText(
  caller: Caller,
  artifactType: ArtifactType,
  artifactId: string
): Promise<{ text: string; row: DocumentData; matterIds: string[] }> {
  if (!isSafeDocId(artifactId)) throw new Error("bad_id")
  if (artifactType === "research_note") {
    const snap = await adminDb().collection(NOTES).doc(artifactId).get()
    const row = snap.data()
    if (!row || row.firmId !== caller.firmId || !(await visibleResearchNote(caller, row))) throw new Error("hidden")
    return { text: researchNoteText(row), row, matterIds: noteMatterIds(row) }
  }
  if (artifactType === "argument_set") {
    const snap = await adminDb().collection(SETS).doc(artifactId).get()
    const row = snap.data()
    if (!row || !(await visibleArgumentSet(caller, row))) throw new Error("hidden")
    const matterIds = Array.isArray(row.matterIds) ? row.matterIds.filter((m): m is string => typeof m === "string") : []
    return { text: argumentSetText(row), row, matterIds }
  }
  if (artifactType === "compendium") {
    const snap = await adminDb().collection(COMPENDIUMS).doc(artifactId).get()
    const row = snap.data()
    if (!row || !(await visibleCompendium(caller, row))) throw new Error("hidden")
    const matterIds = typeof row.matterId === "string" ? [row.matterId] : []
    return { text: compendiumText(row), row, matterIds }
  }
  let draft: DocumentData
  try {
    ;({ draft } = await loadDraftForCaller(caller, artifactId, "draft.read"))
  } catch (err) {
    refuseArtifactExistenceLeak(err)
  }
  const version = draft.currentVersion
  const row = (await adminDb().collection(DRAFTS).doc(artifactId).get()).data() ?? {}
  const cache: LabelCache = new Map()
  const label = await effectiveDraftLabel(caller, artifactId, { ...row, ...draft }, cache)
  if (label === null) throw new Error("hidden")
  const body = await draftBody(caller, artifactId, version)
  if (body === "") throw new Error("hidden")
  const matterIds = typeof row.matterId === "string" ? [row.matterId] : []
  return { text: body, row: { ...row, title: draft.title }, matterIds }
}
