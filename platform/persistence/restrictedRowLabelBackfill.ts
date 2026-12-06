/**
 * Stamp classification onto matter_members, follow_ups, intimation_register, propositions
 * and routing_queue from the row's same-firm matter. A missing label is filled from the matter.
 * A stored label below the matter is raised to it. A stored label at or above the matter is left.
 * A row with no matter, a missing matter, a matter with no label, a firm mismatch, or an unknown
 * non-empty label is skipped. A known label whose matter is missing or incomparable stays alreadyLabeled.
 *
 * clients are stamped from the same-firm entity and the strictest same-firm matter that names the
 * client. jobs copy an absent or null matterId from the same-firm document and use that matter,
 * plus the document's label, as the floor. document_versions and committee_outputs are not stamped:
 * every writer sets classification. The dry-run still counts rows whose label is missing or unknown.
 */
import { createHash } from "node:crypto"
import { clearanceCovers, higherClassification, isClassification, type Classification } from "@/platform/p1/types"

export const RESTRICTED_ROW_COLLECTIONS = [
  "matter_members",
  "follow_ups",
  "intimation_register",
  "propositions",
  "routing_queue",
  "clients",
  "jobs",
] as const

/** Writers always set classification. The dry-run counts a missing or unknown label and writes nothing unless --repair-observed is set. */
export const OBSERVED_LABEL_COLLECTIONS = ["document_versions", "committee_outputs"] as const

export type ObservedLabelCollection = (typeof OBSERVED_LABEL_COLLECTIONS)[number]

export type RestrictedRowCollection = (typeof RESTRICTED_ROW_COLLECTIONS)[number]

export type RestrictedLabelRow = { id: string; data: Record<string, unknown> }

export type RestrictedLabelStamp = {
  collection: RestrictedRowCollection
  id: string
  matterId: string
  classification: Classification
  /** Client row: entity to re-read before the write. */
  entityId?: string
  /** Client row: matters that named this client when the floor was chosen. */
  sourceMatterIds?: readonly string[]
  /** Job row: document whose matterId and label the rules follow. */
  documentId?: string
  /** Present only when the job's matterId field should be written, including null. */
  setMatterId?: string | null
}

export type DerivedLabelPatch = {
  classification?: Classification
  setMatterId?: string | null
}

export type ObservedRepairStamp = {
  collection: ObservedLabelCollection
  id: string
  classification: Classification
  documentId?: string
  matterId?: string
  documentIds?: readonly string[]
}

export type RestrictedLabelPlan = {
  stamps: RestrictedLabelStamp[]
  alreadyLabeled: string[]
  skipped: string[]
  /** Rows whose stored classification is missing or not a known label, before any write. */
  unlabeled: string[]
  observed: Record<ObservedLabelCollection, { unlabeled: number; labeled: number }>
  /** Unlabeled document_versions and committee_outputs that --repair-observed can fill. */
  repairStamps: ObservedRepairStamp[]
}

export type RestrictedLabelInput = {
  matters: readonly RestrictedLabelRow[]
  matterMembers: readonly RestrictedLabelRow[]
  followUps: readonly RestrictedLabelRow[]
  intimations: readonly RestrictedLabelRow[]
  propositions?: readonly RestrictedLabelRow[]
  routingQueue?: readonly RestrictedLabelRow[]
  clients?: readonly RestrictedLabelRow[]
  entities?: readonly RestrictedLabelRow[]
  jobs?: readonly RestrictedLabelRow[]
  documents?: readonly RestrictedLabelRow[]
  documentVersions?: readonly RestrictedLabelRow[]
  committeeOutputs?: readonly RestrictedLabelRow[]
}

function rowKey(collection: string, id: string): string {
  return `${collection}/${id}`
}

function absentLabel(value: unknown): boolean {
  return value === undefined || value === null || value === ""
}

function comparableMatter(
  matters: Map<string, Record<string, unknown>>,
  matterId: unknown,
  rowFirm: unknown
): { matterId: string; classification: Classification } | undefined {
  if (typeof matterId !== "string" || matterId.length === 0) return undefined
  const matter = matters.get(matterId)
  const matterLabel = matter?.classification
  const matterFirm = matter?.firmId
  if (
    !matter ||
    !isClassification(matterLabel) ||
    typeof matterFirm !== "string" ||
    matterFirm.length === 0 ||
    matterFirm !== rowFirm
  ) {
    return undefined
  }
  return { matterId, classification: matterLabel }
}

function firmIdOf(data: Record<string, unknown>): string | undefined {
  return typeof data.firmId === "string" && data.firmId.length > 0 ? data.firmId : undefined
}

function knownLabel(value: unknown): Classification | undefined {
  return isClassification(value) ? value : undefined
}

/** Strictest known label. An empty list has no floor. */
function strictest(labels: readonly Classification[]): Classification | undefined {
  return labels.reduce<Classification | undefined>((best, label) => (best ? higherClassification(best, label) : label), undefined)
}

function noteUnlabeled(unlabeled: string[], key: string, stored: unknown): void {
  if (!isClassification(stored)) unlabeled.push(key)
}

/**
 * The client's floor is the same-firm entity's label and the strictest same-firm matter
 * whose clientId is this row. Null when neither source has a known label.
 */
export function clientLabelPatch(
  row: RestrictedLabelRow,
  entity: Record<string, unknown> | undefined,
  matters: readonly Record<string, unknown>[]
): DerivedLabelPatch | null {
  const firmId = firmIdOf(row.data)
  if (!firmId) return null
  const labels: Classification[] = []
  if (entity && firmIdOf(entity) === firmId) {
    const label = knownLabel(entity.classification)
    if (label) labels.push(label)
  }
  for (const matter of matters) {
    if (firmIdOf(matter) !== firmId || matter.clientId !== row.id) continue
    const label = knownLabel(matter.classification)
    if (label) labels.push(label)
  }
  const floor = strictest(labels)
  const stored = row.data.classification
  if (isClassification(stored)) {
    if (!floor || clearanceCovers(stored, floor)) return null
    return { classification: floor }
  }
  if (!absentLabel(stored) || !floor) return null
  return { classification: floor }
}

function matterIdState(data: Record<string, unknown>): { present: boolean; value: string | null } | undefined {
  if (!("matterId" in data)) return { present: false, value: null }
  const value = data.matterId
  if (value === null) return { present: true, value: null }
  if (typeof value === "string") return { present: true, value }
  return undefined
}

/**
 * A job's matterId, when absent or null, follows the same-firm document (copiedDocumentMatterId).
 * A string already stored on the job is left. The label floor is that matter plus the document.
 */
export function jobLabelPatch(
  row: RestrictedLabelRow,
  document: Record<string, unknown> | undefined,
  matters: ReadonlyMap<string, Record<string, unknown>>
): DerivedLabelPatch | null {
  const firmId = firmIdOf(row.data)
  if (!firmId) return null
  const storedMatter = matterIdState(row.data)
  if (!storedMatter) return null
  const sameDocument = document && firmIdOf(document) === firmId ? document : undefined
  const documentMatter = sameDocument ? matterIdState(sameDocument) : undefined
  let setMatterId: string | null | undefined
  let effective: string | null = storedMatter.present ? storedMatter.value : null
  if (!storedMatter.present || storedMatter.value === null) {
    if (documentMatter && (!storedMatter.present || documentMatter.value !== storedMatter.value)) {
      setMatterId = documentMatter.value
      effective = documentMatter.value
    }
  } else {
    effective = storedMatter.value
  }
  const labels: Classification[] = []
  if (typeof effective === "string" && effective.length > 0) {
    const matter = matters.get(effective)
    if (matter && firmIdOf(matter) === firmId) {
      const label = knownLabel(matter.classification)
      if (label) labels.push(label)
    }
  }
  if (sameDocument) {
    const label = knownLabel(sameDocument.classification)
    if (label) labels.push(label)
  }
  const floor = strictest(labels)
  const stored = row.data.classification
  const patch: DerivedLabelPatch = {}
  if (setMatterId !== undefined) patch.setMatterId = setMatterId
  if (isClassification(stored)) {
    if (floor && !clearanceCovers(stored, floor)) patch.classification = floor
  } else if (absentLabel(stored) && floor) {
    patch.classification = floor
  } else {
    return null
  }
  if (patch.classification === undefined && patch.setMatterId === undefined) return null
  return patch
}

/**
 * A version's repair label is the same-firm document's label, raised to that document's matter.
 * Null when neither source has a known label.
 */
export function documentVersionRepairLabel(
  row: RestrictedLabelRow,
  document: Record<string, unknown> | undefined,
  matters: ReadonlyMap<string, Record<string, unknown>>
): Classification | null {
  const firmId = firmIdOf(row.data)
  if (!firmId || !document || firmIdOf(document) !== firmId) return null
  const labels: Classification[] = []
  const docLabel = knownLabel(document.classification)
  if (docLabel) labels.push(docLabel)
  const matter = matterIdState(document)
  if (matter?.value) {
    const stored = matters.get(matter.value)
    if (stored && firmIdOf(stored) === firmId) {
      const label = knownLabel(stored.classification)
      if (label) labels.push(label)
    }
  }
  return strictest(labels) ?? null
}

/**
 * A committee row's repair label is its matter, or the strictest same-firm document it names.
 * Null when neither source has a known label.
 */
export function committeeOutputRepairLabel(
  row: RestrictedLabelRow,
  documents: ReadonlyMap<string, Record<string, unknown>>,
  matters: ReadonlyMap<string, Record<string, unknown>>
): Classification | null {
  const firmId = firmIdOf(row.data)
  if (!firmId) return null
  const labels: Classification[] = []
  if (typeof row.data.matterId === "string" && row.data.matterId.length > 0) {
    const matter = matters.get(row.data.matterId)
    if (matter && firmIdOf(matter) === firmId) {
      const label = knownLabel(matter.classification)
      if (label) labels.push(label)
    }
  }
  const ids = Array.isArray(row.data.documentIds) ? row.data.documentIds : []
  for (const id of ids) {
    if (typeof id !== "string") continue
    const document = documents.get(id)
    if (!document || firmIdOf(document) !== firmId) continue
    const label = knownLabel(document.classification)
    if (label) labels.push(label)
  }
  return strictest(labels) ?? null
}

function emptyObserved(): RestrictedLabelPlan["observed"] {
  return {
    document_versions: { unlabeled: 0, labeled: 0 },
    committee_outputs: { unlabeled: 0, labeled: 0 },
  }
}

export function planRestrictedRowLabelBackfill(
  input: RestrictedLabelInput,
  options: { repairObserved?: boolean } = {}
): RestrictedLabelPlan {
  const matters = new Map(input.matters.map((row) => [row.id, row.data]))
  const documents = new Map((input.documents ?? []).map((row) => [row.id, row.data]))
  const entities = new Map((input.entities ?? []).map((row) => [row.id, row.data]))
  const stamps: RestrictedLabelStamp[] = []
  const alreadyLabeled: string[] = []
  const skipped: string[] = []
  const unlabeled: string[] = []
  const repairStamps: ObservedRepairStamp[] = []
  const groups: Array<[RestrictedRowCollection, readonly RestrictedLabelRow[]]> = [
    ["matter_members", input.matterMembers],
    ["follow_ups", input.followUps],
    ["intimation_register", input.intimations],
    ["propositions", input.propositions ?? []],
    ["routing_queue", input.routingQueue ?? []],
  ]
  for (const [collection, rows] of groups) {
    for (const row of rows) {
      const key = rowKey(collection, row.id)
      const stored = row.data.classification
      noteUnlabeled(unlabeled, key, stored)
      const matter = comparableMatter(matters, row.data.matterId, row.data.firmId)
      if (isClassification(stored)) {
        if (matter && !clearanceCovers(stored, matter.classification)) {
          stamps.push({ collection, id: row.id, matterId: matter.matterId, classification: matter.classification })
        } else {
          alreadyLabeled.push(key)
        }
        continue
      }
      if (!absentLabel(stored) || !matter) {
        skipped.push(key)
        continue
      }
      stamps.push({ collection, id: row.id, matterId: matter.matterId, classification: matter.classification })
    }
  }
  for (const row of input.clients ?? []) {
    const key = rowKey("clients", row.id)
    const stored = row.data.classification
    noteUnlabeled(unlabeled, key, stored)
    const entityId = typeof row.data.entityId === "string" && row.data.entityId.length > 0 ? row.data.entityId : undefined
    const sourceMatters = input.matters.filter((matter) => matter.data.clientId === row.id)
    const patch = clientLabelPatch(row, entityId ? entities.get(entityId) : undefined, sourceMatters.map((matter) => matter.data))
    if (!patch?.classification) {
      if (isClassification(stored)) alreadyLabeled.push(key)
      else skipped.push(key)
      continue
    }
    stamps.push({
      collection: "clients",
      id: row.id,
      matterId: sourceMatters.find((matter) => matter.data.classification === patch.classification)?.id ?? "",
      classification: patch.classification,
      ...(entityId ? { entityId } : {}),
      sourceMatterIds: sourceMatters.map((matter) => matter.id),
    })
  }
  for (const row of input.jobs ?? []) {
    const key = rowKey("jobs", row.id)
    const stored = row.data.classification
    noteUnlabeled(unlabeled, key, stored)
    const documentId = typeof row.data.documentId === "string" && row.data.documentId.length > 0 ? row.data.documentId : undefined
    const patch = jobLabelPatch(row, documentId ? documents.get(documentId) : undefined, matters)
    if (!patch) {
      if (isClassification(stored)) alreadyLabeled.push(key)
      else skipped.push(key)
      continue
    }
    const classification = patch.classification ?? (isClassification(stored) ? stored : undefined)
    if (!classification) {
      skipped.push(key)
      continue
    }
    const matterId =
      typeof patch.setMatterId === "string"
        ? patch.setMatterId
        : typeof row.data.matterId === "string"
          ? row.data.matterId
          : ""
    stamps.push({
      collection: "jobs",
      id: row.id,
      matterId,
      classification,
      ...(documentId ? { documentId } : {}),
      ...(patch.setMatterId !== undefined ? { setMatterId: patch.setMatterId } : {}),
    })
  }
  const observed = emptyObserved()
  for (const [name, rows] of [
    ["document_versions", input.documentVersions ?? []],
    ["committee_outputs", input.committeeOutputs ?? []],
  ] as const) {
    for (const row of rows) {
      if (isClassification(row.data.classification)) {
        observed[name].labeled += 1
        continue
      }
      const documentId = typeof row.data.documentId === "string" && row.data.documentId.length > 0 ? row.data.documentId : undefined
      const classification =
        name === "document_versions"
          ? documentVersionRepairLabel(row, documentId ? documents.get(documentId) : undefined, matters)
          : committeeOutputRepairLabel(row, documents, matters)
      if (options.repairObserved && classification) {
        const documentIds = Array.isArray(row.data.documentIds)
          ? row.data.documentIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : undefined
        repairStamps.push({
          collection: name,
          id: row.id,
          classification,
          ...(documentId ? { documentId } : {}),
          ...(typeof row.data.matterId === "string" && row.data.matterId.length > 0 ? { matterId: row.data.matterId } : {}),
          ...(documentIds && documentIds.length > 0 ? { documentIds } : {}),
        })
        observed[name].labeled += 1
        continue
      }
      observed[name].unlabeled += 1
      unlabeled.push(rowKey(name, row.id))
    }
  }
  return { stamps, alreadyLabeled, skipped, unlabeled, observed, repairStamps }
}

export type RestrictedLabelCollectionCounts = Record<
  RestrictedRowCollection,
  { change: number; alreadyLabeled: number; skipped: number }
>

function collectionOf(key: string): RestrictedRowCollection | undefined {
  const name = key.split("/")[0]
  return RESTRICTED_ROW_COLLECTIONS.find((collection) => collection === name)
}

/** Counts the plan would change, leave, or skip, one row per restricted collection. */
export function restrictedLabelCountsByCollection(plan: RestrictedLabelPlan): RestrictedLabelCollectionCounts {
  const counts = Object.fromEntries(
    RESTRICTED_ROW_COLLECTIONS.map((name) => [name, { change: 0, alreadyLabeled: 0, skipped: 0 }])
  ) as RestrictedLabelCollectionCounts
  for (const stamp of plan.stamps) counts[stamp.collection].change += 1
  for (const key of plan.alreadyLabeled) {
    const collection = collectionOf(key)
    if (collection) counts[collection].alreadyLabeled += 1
  }
  for (const key of plan.skipped) {
    const collection = collectionOf(key)
    if (collection) counts[collection].skipped += 1
  }
  return counts
}

export function formatRestrictedRowLabelDryRun(plan: RestrictedLabelPlan): string {
  const lines = [
    `[backfill-restricted-row-labels] dry-run stamps=${plan.stamps.length} alreadyLabeled=${plan.alreadyLabeled.length} skipped=${plan.skipped.length}`,
  ]
  const counts = restrictedLabelCountsByCollection(plan)
  for (const collection of RESTRICTED_ROW_COLLECTIONS) {
    const row = counts[collection]
    lines.push(
      `[backfill-restricted-row-labels] collection ${collection} change=${row.change} alreadyLabeled=${row.alreadyLabeled} skipped=${row.skipped}`
    )
  }
  for (const collection of ["clients", "jobs"] as const) {
    const count = plan.unlabeled.filter((key) => key.startsWith(`${collection}/`)).length
    lines.push(`[backfill-restricted-row-labels] unlabeled ${collection}=${count}`)
  }
  for (const collection of OBSERVED_LABEL_COLLECTIONS) {
    const row = plan.observed[collection]
    lines.push(
      `[backfill-restricted-row-labels] unlabeled ${collection}=${row.unlabeled} labeled=${row.labeled}`
    )
  }
  if (plan.repairStamps.length > 0) {
    lines.push(`[backfill-restricted-row-labels] repair=${plan.repairStamps.length}`)
    for (const stamp of plan.repairStamps) {
      lines.push(`repair ${stamp.collection}/${stamp.id} classification=${stamp.classification}`)
    }
  }
  for (const stamp of plan.stamps) {
    const matter = stamp.matterId.length > 0 ? stamp.matterId : "-"
    const matterWrite = stamp.setMatterId === undefined ? "" : ` setMatterId=${stamp.setMatterId === null ? "null" : stamp.setMatterId}`
    lines.push(
      `stamp ${stamp.collection}/${stamp.id} from matter ${matter} classification=${stamp.classification}${matterWrite}`
    )
  }
  for (const key of plan.skipped) lines.push(`skip ${key}`)
  return lines.join("\n")
}

/** Digest of the collections and counts a verify marker must match on the live re-run. */
export function restrictedLabelPlanDigest(plan: RestrictedLabelPlan): string {
  const counts = restrictedLabelCountsByCollection(plan)
  const payload = {
    pending: plan.stamps.length,
    skipped: plan.skipped.length,
    unlabeled: plan.unlabeled.length,
    repair: plan.repairStamps.length,
    byCollection: RESTRICTED_ROW_COLLECTIONS.map((name) => ({
      name,
      change: counts[name].change,
      alreadyLabeled: counts[name].alreadyLabeled,
      skipped: counts[name].skipped,
    })),
    observed: OBSERVED_LABEL_COLLECTIONS.map((name) => ({
      name,
      unlabeled: plan.observed[name].unlabeled,
      labeled: plan.observed[name].labeled,
    })),
  }
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}
