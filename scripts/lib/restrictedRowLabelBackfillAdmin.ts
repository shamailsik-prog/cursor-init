/**
 * Admin SDK side of the restricted-row label stamp. Lives with the operator scripts:
 * the Next server never imports it.
 */
import { isClassification, type Classification } from "@/platform/p1/types"
import type { RestrictedLabelInput, RestrictedLabelRow, RestrictedLabelStamp } from "@/platform/persistence/restrictedRowLabelBackfill"

type DocSnap = { exists: boolean; id: string; data(): unknown }

export type LabelAdminLike = {
  collection(name: string): {
    get(): Promise<{ docs: DocSnap[] }>
    doc(id: string): unknown
  }
  runTransaction<T>(fn: (tx: {
    get(ref: unknown): Promise<{ exists: boolean; data(): unknown }>
    update(ref: unknown, data: Record<string, unknown>): unknown
  }) => Promise<T>): Promise<T>
}

function rowsOf(docs: DocSnap[]): RestrictedLabelRow[] {
  return docs.map((docSnap) => ({ id: docSnap.id, data: (docSnap.data() ?? {}) as Record<string, unknown> }))
}

export async function readRestrictedLabelRows(db: LabelAdminLike): Promise<RestrictedLabelInput> {
  const load = async (name: string) => rowsOf((await db.collection(name).get()).docs)
  const [matters, matterMembers, followUps, intimations] = await Promise.all([
    load("matters"),
    load("matter_members"),
    load("follow_ups"),
    load("intimation_register"),
  ])
  return { matters, matterMembers, followUps, intimations }
}

/** Writes the matter's current label only while the row still has none. A stored label is not replaced. */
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
    if (isClassification(row.classification)) return "skipped"
    if (!isClassification(matter.classification)) return "skipped"
    if (typeof matter.firmId !== "string" || matter.firmId.length === 0 || matter.firmId !== row.firmId) return "skipped"
    const classification: Classification = matter.classification
    tx.update(rowRef, { classification })
    return "written"
  })
}
