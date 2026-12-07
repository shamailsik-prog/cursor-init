/**
 * Admin SDK side of the convert backfill. Pages every copy collection.
 * The Next server never imports it.
 */
import { FieldPath } from "firebase-admin/firestore"
import {
  planConvertCopyBackfill,
  CONVERT_COPY_COLLECTIONS,
  type ConvertCopyInput,
  type ConvertCopyStamp,
} from "@/platform/persistence/convertCopyBackfill"
import type { RestrictedLabelRow } from "@/platform/persistence/restrictedRowLabelBackfill"

type DocSnap = { exists: boolean; id: string; data(): unknown }

type PageQuery = {
  orderBy(field: unknown): PageQuery
  limit(n: number): PageQuery
  startAfter(cursor: DocSnap): PageQuery
  get(): Promise<{ docs: DocSnap[] }>
}

export type ConvertAdminLike = {
  collection(name: string): PageQuery & { doc(id: string): unknown }
  runTransaction<T>(fn: (tx: {
    get(ref: unknown): Promise<{ exists: boolean; data(): unknown }>
    update(ref: unknown, data: Record<string, unknown>): unknown
  }) => Promise<T>): Promise<T>
}

export const CONVERT_COPY_PAGE_SIZE = 200

const INPUT_KEY: Record<(typeof CONVERT_COPY_COLLECTIONS)[number], keyof ConvertCopyInput> = {
  document_workflow: "documentWorkflow",
  workflow_events: "workflowEvents",
  workflow_ops_activity: "workflowOpsActivity",
  document_versions: "documentVersions",
  jobs: "jobs",
  ocr_texts: "ocrTexts",
  evidence_items: "evidenceItems",
  custody_events: "custodyEvents",
  committee_outputs: "committeeOutputs",
  audit_log: "auditLog",
}

function rowsOf(docs: DocSnap[]): RestrictedLabelRow[] {
  return docs.map((docSnap) => ({ id: docSnap.id, data: (docSnap.data() ?? {}) as Record<string, unknown> }))
}

async function readCollection(db: ConvertAdminLike, name: string, pageSize: number): Promise<RestrictedLabelRow[]> {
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

export async function readConvertCopyRows(db: ConvertAdminLike, pageSize = CONVERT_COPY_PAGE_SIZE): Promise<ConvertCopyInput> {
  const documents = await readCollection(db, "documents", pageSize)
  const input: ConvertCopyInput = { documents }
  await Promise.all(
    CONVERT_COPY_COLLECTIONS.map(async (collection) => {
      const rows = await readCollection(db, collection, pageSize)
      const key = INPUT_KEY[collection]
      if (key !== "documents") input[key] = rows
    })
  )
  return input
}

function dataOf(snap: { exists: boolean; data(): unknown } | undefined): Record<string, unknown> | undefined {
  if (!snap?.exists) return undefined
  return (snap.data() ?? {}) as Record<string, unknown>
}

/**
 * One transaction for the batch. Every read finishes before any update.
 * A row whose document no longer resolves to the planned matter is blocked.
 * A row that already stores that matter is left.
 */
export async function stampConvertCopyBatch(
  db: ConvertAdminLike,
  planned: readonly ConvertCopyStamp[]
): Promise<{ written: number; blocked: number }> {
  if (planned.length === 0) return { written: 0, blocked: 0 }
  return db.runTransaction(async (tx) => {
    const loaded = []
    for (const item of planned) {
      const rowRef = db.collection(item.collection).doc(item.id)
      const rowSnap = await tx.get(rowRef)
      const docs = []
      for (const documentId of item.documentIds) {
        docs.push({ id: documentId, snap: await tx.get(db.collection("documents").doc(documentId)) })
      }
      loaded.push({ item, rowRef, rowSnap, docs })
    }
    let written = 0
    let blocked = 0
    for (const entry of loaded) {
      const row = dataOf(entry.rowSnap)
      if (!row) {
        blocked += 1
        continue
      }
      const documents = entry.docs.flatMap((doc) => {
        const data = dataOf(doc.snap)
        return data ? [{ id: doc.id, data }] : []
      })
      const again = planConvertCopyBackfill({
        documents,
        [INPUT_KEY[entry.item.collection]]: [{ id: entry.item.id, data: row }],
      })
      const stamp = again.stamps.find((item) => item.id === entry.item.id && item.collection === entry.item.collection)
      if (!stamp || stamp.matterId !== entry.item.matterId) {
        if (again.alreadySet.some((key) => key === `${entry.item.collection}/${entry.item.id}`)) continue
        blocked += 1
        continue
      }
      tx.update(entry.rowRef, { matterId: stamp.matterId })
      written += 1
    }
    return { written, blocked }
  })
}
