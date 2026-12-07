/**
 * Admin SDK side of the restricted-row label stamp. Lives with the operator scripts:
 * the Next server never imports it. Pages each collection.
 * Emulator mode accepts only 127.0.0.1, localhost, or ::1, and refuses when a real
 * credential variable is set. A real project is opened by the operator script only
 * after an explicit credential is present, so this module does not call the metadata server.
 */
import { FieldPath } from "firebase-admin/firestore"
import { clearanceCovers, isClassification, type Classification } from "@/platform/p1/types"
import { REAL_CREDENTIAL_ENV_NAMES } from "./deployMarkerBinding"
import { emulatorHostSet } from "./projectMarkerGuard"
import {
  clientLabelPatch,
  committeeOutputRepairLabel,
  documentVersionRepairLabel,
  jobLabelPatch,
  type ObservedRepairStamp,
  type RestrictedLabelInput,
  type RestrictedLabelRow,
  type RestrictedLabelStamp,
} from "@/platform/persistence/restrictedRowLabelBackfill"

type DocSnap = { exists: boolean; id: string; data(): unknown }

type PageQuery = {
  orderBy(field: unknown): PageQuery
  limit(n: number): PageQuery
  startAfter(cursor: DocSnap): PageQuery
  get(): Promise<{ docs: DocSnap[]; size?: number }>
}

export type LabelAdminLike = {
  collection(name: string): PageQuery & {
    doc(id: string): unknown
  }
  runTransaction<T>(fn: (tx: {
    get(ref: unknown): Promise<{ exists: boolean; data(): unknown }>
    update(ref: unknown, data: Record<string, unknown>): unknown
  }) => Promise<T>): Promise<T>
}

export const RESTRICTED_LABEL_PAGE_SIZE = 200

function rowsOf(docs: DocSnap[]): RestrictedLabelRow[] {
  return docs.map((docSnap) => ({ id: docSnap.id, data: (docSnap.data() ?? {}) as Record<string, unknown> }))
}

function absentLabel(value: unknown): boolean {
  return value === undefined || value === null || value === ""
}

/** Host with an optional port removed. `[::1]:8080` yields `::1`. */
function emulatorHostname(host: string): string {
  const trimmed = host.trim()
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]")
    return end > 1 ? trimmed.slice(1, end) : trimmed
  }
  const colon = trimmed.lastIndexOf(":")
  if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) return trimmed.slice(0, colon)
  return trimmed
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase()
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}

export function explicitCredentialSet(env: NodeJS.ProcessEnv = process.env): boolean {
  return REAL_CREDENTIAL_ENV_NAMES.some((name) => {
    const value = env[name]
    return typeof value === "string" && value.trim().length > 0
  })
}

function demoProjectId(value: string): boolean {
  return value.trim().startsWith("demo-")
}

/** GCLOUD_PROJECT or FIREBASE_CONFIG naming a project outside the demo-* emulator ids. */
export function emulatorPointsAtRealProject(env: NodeJS.ProcessEnv): boolean {
  const cloud = env.GCLOUD_PROJECT
  if (typeof cloud === "string" && cloud.trim().length > 0 && !demoProjectId(cloud)) return true
  const config = env.FIREBASE_CONFIG
  if (typeof config !== "string" || config.trim().length === 0) return false
  try {
    const parsed: unknown = JSON.parse(config)
    const projectId = parsed && typeof parsed === "object" ? (parsed as { projectId?: unknown }).projectId : undefined
    return typeof projectId !== "string" || !demoProjectId(projectId)
  } catch {
    return true
  }
}

/** Refuses unless the process is pointed at 127.0.0.1, localhost, or ::1, with no Admin SDK credential, and no real project id in the emulator env. Call this before initializeApp. */
export function assertRestrictedLabelEmulator(env: NodeJS.ProcessEnv = process.env): void {
  if (explicitCredentialSet(env)) {
    throw new Error("backfill-restricted-row-labels refuses FIRESTORE_EMULATOR_HOST when a real credential is set")
  }
  const host = env.FIRESTORE_EMULATOR_HOST
  if (typeof host !== "string" || !isLoopbackHostname(emulatorHostname(host))) {
    throw new Error("backfill-restricted-row-labels refuses to run unless FIRESTORE_EMULATOR_HOST is a loopback address (127.0.0.1, localhost, or ::1)")
  }
  if (emulatorPointsAtRealProject(env)) {
    throw new Error("backfill-restricted-row-labels refuses emulator mode when GCLOUD_PROJECT or FIREBASE_CONFIG names a non-demo project")
  }
}

/**
 * A real project needs GOOGLE_APPLICATION_CREDENTIALS or an explicit --allow-adc.
 * FIREBASE_TOKEN and FIREBASE_SERVICE_ACCOUNT_JSON do not count. The gcloud ADC
 * file and the metadata server are not used unless --allow-adc is present.
 * Call this before initializeApp.
 */
export function assertRealProjectCredential(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = []): void {
  if (typeof env.FIRESTORE_EMULATOR_HOST === "string" && env.FIRESTORE_EMULATOR_HOST.trim().length > 0) return
  if (explicitCredentialSet(env)) return
  if (argv.includes("--allow-adc")) return
  throw new Error("backfill-restricted-row-labels refuses a real project with no explicit credential")
}

export function suppressEmulatorMetadataLookup(env: NodeJS.ProcessEnv = process.env): void {
  if (emulatorHostSet(env)) process.env.METADATA_SERVER_DETECTION = "none"
}

async function readCollection(db: LabelAdminLike, name: string, pageSize: number): Promise<RestrictedLabelRow[]> {
  const rows: RestrictedLabelRow[] = []
  let cursor: DocSnap | undefined
  for (;;) {
    let query = db.collection(name).orderBy(FieldPath.documentId()).limit(pageSize)
    if (cursor) query = query.startAfter(cursor)
    const snap = await query.get()
    const docs = snap.docs
    rows.push(...rowsOf(docs))
    if (docs.length < pageSize) return rows
    const next = docs[docs.length - 1]
    if (!next || next.id === cursor?.id) return rows
    cursor = next
  }
}

export async function readRestrictedLabelRows(
  db: LabelAdminLike,
  pageSize = RESTRICTED_LABEL_PAGE_SIZE
): Promise<RestrictedLabelInput> {
  const [
    matters,
    matterMembers,
    followUps,
    intimations,
    propositions,
    routingQueue,
    clients,
    entities,
    jobs,
    documents,
    documentVersions,
    committeeOutputs,
  ] = await Promise.all([
    readCollection(db, "matters", pageSize),
    readCollection(db, "matter_members", pageSize),
    readCollection(db, "follow_ups", pageSize),
    readCollection(db, "intimation_register", pageSize),
    readCollection(db, "propositions", pageSize),
    readCollection(db, "routing_queue", pageSize),
    readCollection(db, "clients", pageSize),
    readCollection(db, "entities", pageSize),
    readCollection(db, "jobs", pageSize),
    readCollection(db, "documents", pageSize),
    readCollection(db, "document_versions", pageSize),
    readCollection(db, "committee_outputs", pageSize),
  ])
  return {
    matters,
    matterMembers,
    followUps,
    intimations,
    propositions,
    routingQueue,
    clients,
    entities,
    jobs,
    documents,
    documentVersions,
    committeeOutputs,
  }
}

const MATTER_CHILD = new Set<RestrictedLabelStamp["collection"]>([
  "matter_members",
  "follow_ups",
  "intimation_register",
  "propositions",
  "routing_queue",
])

type TxSnap = { exists: boolean; data(): unknown }

function dataOf(snap: TxSnap | undefined): Record<string, unknown> | undefined {
  if (!snap?.exists) return undefined
  return (snap.data() ?? {}) as Record<string, unknown>
}

/**
 * The matter's label when the row should be raised to it. Null when the row is left:
 * missing row or matter, firm mismatch, unknown non-empty label, or a label already at
 * or above the matter.
 */
export function labelToStamp(
  row: Record<string, unknown>,
  matter: Record<string, unknown>
): Classification | null {
  if (!isClassification(matter.classification)) return null
  if (typeof matter.firmId !== "string" || matter.firmId.length === 0 || matter.firmId !== row.firmId) return null
  const stored = row.classification
  if (isClassification(stored)) {
    if (clearanceCovers(stored, matter.classification)) return null
  } else if (!absentLabel(stored)) {
    return null
  }
  return matter.classification
}

/**
 * Writes the matter's current label when the row has none, or when its stored label is below
 * the matter. A label at or above the matter is left. An unknown non-empty label is left.
 */
export async function stampRestrictedRowLabel(
  db: LabelAdminLike,
  planned: RestrictedLabelStamp
): Promise<"written" | "skipped"> {
  const result = await stampRestrictedRowLabelBatch(db, [planned])
  return result.written === 1 ? "written" : "skipped"
}

/**
 * One transaction for the batch: every read finishes before any update.
 * A row that no longer needs the stamp is skipped inside the same transaction.
 */
export async function stampRestrictedRowLabelBatch(
  db: LabelAdminLike,
  planned: readonly RestrictedLabelStamp[]
): Promise<{ written: number; skipped: number }> {
  if (planned.length === 0) return { written: 0, skipped: 0 }
  return db.runTransaction(async (tx) => {
    const loaded = []
    for (const item of planned) {
      const rowRef = db.collection(item.collection).doc(item.id)
      const rowSnap = await tx.get(rowRef)
      if (MATTER_CHILD.has(item.collection)) {
        const matterSnap = await tx.get(db.collection("matters").doc(item.matterId))
        loaded.push({ item, rowRef, rowSnap, matterSnap })
        continue
      }
      if (item.collection === "clients") {
        const entitySnap = item.entityId ? await tx.get(db.collection("entities").doc(item.entityId)) : undefined
        const matterSnaps = []
        for (const matterId of item.sourceMatterIds ?? []) {
          matterSnaps.push(await tx.get(db.collection("matters").doc(matterId)))
        }
        loaded.push({ item, rowRef, rowSnap, entitySnap, matterSnaps })
        continue
      }
      const docSnap = item.documentId ? await tx.get(db.collection("documents").doc(item.documentId)) : undefined
      const row = dataOf(rowSnap)
      const document = dataOf(docSnap)
      const matterIds = new Set<string>()
      if (row && typeof row.matterId === "string" && row.matterId.length > 0) matterIds.add(row.matterId)
      if (document && typeof document.matterId === "string" && document.matterId.length > 0) matterIds.add(document.matterId)
      const matterById = new Map<string, TxSnap>()
      for (const matterId of matterIds) matterById.set(matterId, await tx.get(db.collection("matters").doc(matterId)))
      loaded.push({ item, rowRef, rowSnap, docSnap, matterById })
    }
    let written = 0
    let skipped = 0
    for (const entry of loaded) {
      const row = dataOf(entry.rowSnap)
      if (!row) {
        skipped += 1
        continue
      }
      if (MATTER_CHILD.has(entry.item.collection)) {
        const matter = dataOf(entry.matterSnap)
        const classification = matter ? labelToStamp(row, matter) : null
        if (!classification) {
          skipped += 1
          continue
        }
        tx.update(entry.rowRef, { classification })
        written += 1
        continue
      }
      if (entry.item.collection === "clients") {
        const matters = (entry.matterSnaps ?? []).flatMap((snap: TxSnap) => {
          const data = dataOf(snap)
          return data ? [data] : []
        })
        const patch = clientLabelPatch({ id: entry.item.id, data: row }, dataOf(entry.entitySnap), matters)
        if (!patch?.classification) {
          skipped += 1
          continue
        }
        tx.update(entry.rowRef, { classification: patch.classification })
        written += 1
        continue
      }
      const document = dataOf(entry.docSnap)
      const matters = new Map<string, Record<string, unknown>>()
      for (const [matterId, snap] of entry.matterById ?? []) {
        const data = dataOf(snap)
        if (data) matters.set(matterId, data)
      }
      const patch = jobLabelPatch({ id: entry.item.id, data: row }, document, matters)
      if (!patch) {
        skipped += 1
        continue
      }
      const update: Record<string, unknown> = {}
      if (patch.classification) update.classification = patch.classification
      if (patch.setMatterId !== undefined) update.matterId = patch.setMatterId
      if (Object.keys(update).length === 0) {
        skipped += 1
        continue
      }
      tx.update(entry.rowRef, update)
      written += 1
    }
    return { written, skipped }
  })
}

/** One repair transaction stays inside this cap so a large set commits in pieces. */
export const REPAIR_TX_BATCH = 200

async function stampObservedRepairTransaction(
  db: LabelAdminLike,
  planned: readonly ObservedRepairStamp[]
): Promise<{ written: number; skipped: number }> {
  if (planned.length === 0) return { written: 0, skipped: 0 }
  if (planned.length > REPAIR_TX_BATCH) {
    throw new Error("repair transaction exceeds the batch cap")
  }
  return db.runTransaction(async (tx) => {
    const loaded = []
    for (const item of planned) {
      const rowRef = db.collection(item.collection).doc(item.id)
      const rowSnap = await tx.get(rowRef)
      const documentIds = item.collection === "document_versions" ? (item.documentId ? [item.documentId] : []) : [...(item.documentIds ?? [])]
      const documentSnaps = []
      for (const documentId of documentIds) {
        documentSnaps.push(await tx.get(db.collection("documents").doc(documentId)))
      }
      const matterIds = new Set<string>()
      if (item.matterId) matterIds.add(item.matterId)
      for (const snap of documentSnaps) {
        const data = dataOf(snap)
        if (data && typeof data.matterId === "string" && data.matterId.length > 0) matterIds.add(data.matterId)
      }
      const matterSnaps = new Map<string, TxSnap>()
      for (const matterId of matterIds) matterSnaps.set(matterId, await tx.get(db.collection("matters").doc(matterId)))
      loaded.push({ item, rowRef, rowSnap, documentSnaps, matterSnaps })
    }
    let written = 0
    let skipped = 0
    for (const entry of loaded) {
      const row = dataOf(entry.rowSnap)
      if (!row) {
        skipped += 1
        continue
      }
      const stored = row.classification
      if (typeof stored === "string" && stored.length > 0) {
        skipped += 1
        continue
      }
      const documents = new Map<string, Record<string, unknown>>()
      entry.documentSnaps.forEach((snap, index) => {
        const data = dataOf(snap)
        const id = entry.item.collection === "document_versions" ? entry.item.documentId : entry.item.documentIds?.[index]
        if (data && id) documents.set(id, data)
      })
      const matters = new Map<string, Record<string, unknown>>()
      for (const [matterId, snap] of entry.matterSnaps) {
        const data = dataOf(snap)
        if (data) matters.set(matterId, data)
      }
      const classification =
        entry.item.collection === "document_versions"
          ? documentVersionRepairLabel(
              { id: entry.item.id, data: row },
              entry.item.documentId ? documents.get(entry.item.documentId) : undefined,
              matters
            )
          : committeeOutputRepairLabel({ id: entry.item.id, data: row }, documents, matters)
      if (!classification || classification !== entry.item.classification) {
        skipped += 1
        continue
      }
      tx.update(entry.rowRef, { classification })
      written += 1
    }
    return { written, skipped }
  })
}

/**
 * Fills a missing label on document_versions and committee_outputs from the same-firm
 * document or matter. Each transaction re-reads the row and skips it when a label
 * is already stored, so a label is never overwritten or lowered. At most
 * REPAIR_TX_BATCH rows share a transaction. An earlier batch stays committed
 * when a later batch fails.
 */
export async function stampObservedRepairBatch(
  db: LabelAdminLike,
  planned: readonly ObservedRepairStamp[]
): Promise<{ written: number; skipped: number }> {
  let written = 0
  let skipped = 0
  for (let index = 0; index < planned.length; index += REPAIR_TX_BATCH) {
    const slice = planned.slice(index, index + REPAIR_TX_BATCH)
    const result = await stampObservedRepairTransaction(db, slice)
    written += result.written
    skipped += result.skipped
  }
  return { written, skipped }
}
