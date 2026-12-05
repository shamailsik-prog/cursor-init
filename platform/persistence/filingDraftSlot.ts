import { filingSlotId, isLiveFilingStatus, PackageAlreadyOpenError } from "@/platform/d4/filingSlot"
import { doc, runTransaction, type Firestore } from "@/platform/persistence/firestoreDbModular"
import type { FilingPackage } from "@/platform/spine/store"

type SlotTransaction = {
  get: (ref: ReturnType<typeof doc>) => Promise<{ exists: () => boolean; data: () => unknown }>
  set: (ref: ReturnType<typeof doc>, data: unknown) => void
  delete: (ref: ReturnType<typeof doc>) => void
}

type SlottedPackage = {
  id: string
  firmId: string
  matterId: string
  draftId: string
  draftVersion?: number
}

/** One live package per draft version, in the memory repository. */
export function assertNoOtherLivePackage(packages: Iterable<FilingPackage>, row: FilingPackage): void {
  const version = typeof row.draftVersion === "number" ? row.draftVersion : 0
  for (const pkg of packages) {
    if (pkg.id === row.id) continue
    const pkgVersion = typeof pkg.draftVersion === "number" ? pkg.draftVersion : 0
    if (pkg.draftId === row.draftId && pkgVersion === version && isLiveFilingStatus(pkg.status)) {
      throw new PackageAlreadyOpenError()
    }
  }
}

/**
 * Reserves `filing_draft_slots/{draftId}_{version}` and writes the package in one transaction.
 * The slot carries `matterId` so matter erasure removes it with the package.
 */
export async function reserveFilingPackage(db: Firestore, row: FilingPackage): Promise<void> {
  const version = typeof row.draftVersion === "number" ? row.draftVersion : 0
  const slotRef = doc(db, "filing_draft_slots", filingSlotId(row.draftId, version))
  const packageRef = doc(db, "filing_packages", row.id)
  await runTransaction(db, async (tx) => {
    const slot = await tx.get(slotRef)
    if (slot.exists()) {
      const data = slot.data() as { firmId?: string; packageId?: string }
      if (data.firmId !== row.firmId) throw new PackageAlreadyOpenError()
      const existing = data.packageId ? await tx.get(doc(db, "filing_packages", data.packageId)) : null
      const existingStatus = (existing?.data() as { status?: unknown } | undefined)?.status
      if (isLiveFilingStatus(existingStatus)) throw new PackageAlreadyOpenError()
    }
    tx.set(packageRef, row)
    tx.set(slotRef, {
      firmId: row.firmId,
      matterId: row.matterId,
      draftId: row.draftId,
      version,
      packageId: row.id,
    })
  })
}

/** The draft row a decision re-reads, including a Functions version body and document type. */
export async function readFilingDecisionDraft(
  tx: SlotTransaction,
  db: Firestore,
  draftId: string
): Promise<Record<string, unknown> | null> {
  const draftSnap = await tx.get(doc(db, "drafts", draftId))
  if (!draftSnap.exists()) return null
  const data = (draftSnap.data() ?? {}) as Record<string, unknown>
  let body = typeof data.body === "string" ? data.body : undefined
  let title = typeof data.title === "string" ? data.title : undefined
  const version = typeof data.currentVersion === "number" ? data.currentVersion : null
  if (version !== null && typeof body !== "string") {
    const versionSnap = await tx.get(doc(db, "draft_versions", `${draftId}_${version}`))
    const versionRow = versionSnap.data() as Record<string, unknown> | undefined
    if (typeof versionRow?.body === "string") body = versionRow.body
    if (typeof versionRow?.title === "string") title = versionRow.title
  }
  const templateId =
    typeof data.templateId === "string"
      ? data.templateId
      : typeof data.documentTypeId === "string"
        ? data.documentTypeId
        : undefined
  return { ...data, body, title, templateId }
}

/** A rejection frees the slot even when the draft document is already gone. */
export function releaseFilingSlot(
  tx: SlotTransaction,
  db: Firestore,
  status: unknown,
  current: SlottedPackage
): void {
  if (status !== "rejected" || typeof current.draftVersion !== "number") return
  tx.delete(doc(db, "filing_draft_slots", filingSlotId(current.draftId, current.draftVersion)))
}
