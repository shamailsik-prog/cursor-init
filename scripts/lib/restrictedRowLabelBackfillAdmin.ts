/**
 * Admin SDK side of the restricted-row label stamp. Lives with the operator scripts:
 * the Next server never imports it. Pages each collection. Refuses a project that is
 * not the Firestore emulator.
 */
import { FieldPath } from "firebase-admin/firestore"
import { clearanceCovers, isClassification, type Classification } from "@/platform/p1/types"
import type { RestrictedLabelInput, RestrictedLabelRow, RestrictedLabelStamp } from "@/platform/persistence/restrictedRowLabelBackfill"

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
  if (host === "localhost" || host === "::1") return true
  const parts = host.split(".")
  if (parts.length !== 4 || parts[0] !== "127") return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** Refuses unless the process is pointed at a loopback Firestore emulator. Call this before initializeApp. */
export function assertRestrictedLabelEmulator(env: NodeJS.ProcessEnv = process.env): void {
  const host = env.FIRESTORE_EMULATOR_HOST
  if (typeof host !== "string" || !isLoopbackHostname(emulatorHostname(host))) {
    throw new Error("backfill-restricted-row-labels refuses to run unless FIRESTORE_EMULATOR_HOST is a loopback address")
  }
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
  const [matters, matterMembers, followUps, intimations, propositions, routingQueue] = await Promise.all([
    readCollection(db, "matters", pageSize),
    readCollection(db, "matter_members", pageSize),
    readCollection(db, "follow_ups", pageSize),
    readCollection(db, "intimation_register", pageSize),
    readCollection(db, "propositions", pageSize),
    readCollection(db, "routing_queue", pageSize),
  ])
  return { matters, matterMembers, followUps, intimations, propositions, routingQueue }
}

/**
 * Writes the matter's current label when the row has none, or when its stored label is below
 * the matter. A label at or above the matter is left. An unknown non-empty label is left.
 */
export async function stampRestrictedRowLabel(
  db: LabelAdminLike,
  planned: RestrictedLabelStamp
): Promise<"written" | "skipped"> {
  const rowRef = db.collection(planned.collection).doc(planned.id)
  const matterRef = db.collection("matters").doc(planned.matterId)
  return db.runTransaction(async (tx) => {
    const rowSnap = await tx.get(rowRef)
    const matterSnap = await tx.get(matterRef)
    if (!rowSnap.exists || !matterSnap.exists) return "skipped"
    const row = (rowSnap.data() ?? {}) as Record<string, unknown>
    const matter = (matterSnap.data() ?? {}) as Record<string, unknown>
    if (!isClassification(matter.classification)) return "skipped"
    if (typeof matter.firmId !== "string" || matter.firmId.length === 0 || matter.firmId !== row.firmId) return "skipped"
    const stored = row.classification
    if (isClassification(stored)) {
      if (clearanceCovers(stored, matter.classification)) return "skipped"
    } else if (!absentLabel(stored)) {
      return "skipped"
    }
    const classification: Classification = matter.classification
    tx.update(rowRef, { classification })
    return "written"
  })
}
