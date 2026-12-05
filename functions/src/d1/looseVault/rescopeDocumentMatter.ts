import type {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  QueryDocumentSnapshot,
  Transaction,
} from "firebase-admin/firestore"

/**
 * PR310-L-001: copies of a document's matterId. convertToMatter used to write
 * only documents/{id}. These rows are re-scoped in that same transaction, and
 * an emulator-only backfill heals rows converted before this release.
 * Rules still derive scope from the current document when a copy's matterId is null.
 */
const COPY_QUERIES: readonly { collection: string; field: "documentId" }[] = [
  { collection: "workflow_events", field: "documentId" },
  { collection: "workflow_ops_activity", field: "documentId" },
  { collection: "document_versions", field: "documentId" },
  { collection: "jobs", field: "documentId" },
  { collection: "ocr_texts", field: "documentId" },
  { collection: "evidence_items", field: "documentId" },
  { collection: "custody_events", field: "documentId" },
]

export type DocumentMatterCopies = {
  workflow: DocumentSnapshot | null
  queried: QueryDocumentSnapshot[]
  audits: QueryDocumentSnapshot[]
  committee: QueryDocumentSnapshot[]
}

function staleMatter(data: DocumentData | undefined): boolean {
  if (!data) return false
  return data.matterId === null || data.matterId === undefined
}

function sameFirm(data: DocumentData, firmId: string): boolean {
  return data.firmId === firmId
}

/** Reads only. Call before any write in the transaction. */
export async function readDocumentMatterCopies(
  tx: Transaction,
  db: Firestore,
  docId: string
): Promise<DocumentMatterCopies> {
  const workflowSnap = await tx.get(db.collection("document_workflow").doc(docId))
  const queried: QueryDocumentSnapshot[] = []
  for (const spec of COPY_QUERIES) {
    const snap = await tx.get(db.collection(spec.collection).where(spec.field, "==", docId).limit(100))
    queried.push(...snap.docs)
  }
  const byPath = await tx.get(db.collection("audit_log").where("target", "==", `documents/${docId}`).limit(100))
  const byId = await tx.get(db.collection("audit_log").where("target", "==", docId).limit(100))
  const committee = await tx.get(
    db.collection("committee_outputs").where("documentIds", "array-contains", docId).limit(20)
  )
  return {
    workflow: workflowSnap.exists ? workflowSnap : null,
    queried,
    audits: [...byPath.docs, ...byId.docs],
    committee: committee.docs,
  }
}

/** Writes only. A row that already names a matter is left alone. */
export function writeDocumentMatterCopies(
  tx: Transaction,
  firmId: string,
  matterId: string,
  copies: DocumentMatterCopies
): number {
  let updated = 0
  const apply = (snap: { ref: DocumentReference; data: () => DocumentData | undefined }) => {
    const data = snap.data()
    if (!data || !sameFirm(data, firmId) || !staleMatter(data)) return
    tx.update(snap.ref, { matterId })
    updated += 1
  }
  if (copies.workflow) apply(copies.workflow)
  for (const snap of copies.queried) apply(snap)
  for (const snap of copies.audits) apply(snap)
  for (const snap of copies.committee) apply(snap)
  return updated
}

/**
 * Heals copies that are still matterId null after an earlier convert.
 * Refuses to run unless the Firestore emulator is the target.
 */
export async function backfillStaleDocumentMatterCopies(db: Firestore): Promise<{ updated: number }> {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("refusing to backfill document matter copies without FIRESTORE_EMULATOR_HOST")
  }
  let updated = 0
  const pending: { ref: DocumentReference; matterId: string }[] = []
  const consider = async (snap: QueryDocumentSnapshot, documentId: string) => {
    const data = snap.data()
    if (!staleMatter(data) || documentId.length === 0) return
    const document = await db.collection("documents").doc(documentId).get()
    const matterId = document.get("matterId")
    const firmId = document.get("firmId")
    if (!document.exists || typeof matterId !== "string" || matterId.length === 0) return
    if (typeof firmId !== "string" || !sameFirm(data, firmId)) return
    pending.push({ ref: snap.ref, matterId })
  }
  const workflow = await db.collection("document_workflow").where("matterId", "==", null).get()
  for (const snap of workflow.docs) await consider(snap, snap.id)
  for (const spec of COPY_QUERIES) {
    const page = await db.collection(spec.collection).where("matterId", "==", null).get()
    for (const snap of page.docs) {
      const documentId = snap.get(spec.field)
      await consider(snap, typeof documentId === "string" ? documentId : "")
    }
  }
  for (const row of pending) {
    await row.ref.update({ matterId: row.matterId })
    updated += 1
  }
  return { updated }
}
