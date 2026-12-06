/**
 * Stamp classification onto matter_members, follow_ups, intimation_register, propositions
 * and routing_queue from the row's same-firm matter. A missing label is filled from the matter.
 * A stored label below the matter is raised to it. A stored label at or above the matter is left.
 * A row with no matter, a missing matter, a matter with no label, a firm mismatch, or an unknown
 * non-empty label is skipped. A known label whose matter is missing or incomparable stays alreadyLabeled.
 */
import { clearanceCovers, isClassification, type Classification } from "@/platform/p1/types"

export const RESTRICTED_ROW_COLLECTIONS = [
  "matter_members",
  "follow_ups",
  "intimation_register",
  "propositions",
  "routing_queue",
] as const

export type RestrictedRowCollection = (typeof RESTRICTED_ROW_COLLECTIONS)[number]

export type RestrictedLabelRow = { id: string; data: Record<string, unknown> }

export type RestrictedLabelStamp = {
  collection: RestrictedRowCollection
  id: string
  matterId: string
  classification: Classification
}

export type RestrictedLabelPlan = {
  stamps: RestrictedLabelStamp[]
  alreadyLabeled: string[]
  skipped: string[]
}

export type RestrictedLabelInput = {
  matters: readonly RestrictedLabelRow[]
  matterMembers: readonly RestrictedLabelRow[]
  followUps: readonly RestrictedLabelRow[]
  intimations: readonly RestrictedLabelRow[]
  propositions?: readonly RestrictedLabelRow[]
  routingQueue?: readonly RestrictedLabelRow[]
}

function rowKey(collection: RestrictedRowCollection, id: string): string {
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

export function planRestrictedRowLabelBackfill(input: RestrictedLabelInput): RestrictedLabelPlan {
  const matters = new Map(input.matters.map((row) => [row.id, row.data]))
  const stamps: RestrictedLabelStamp[] = []
  const alreadyLabeled: string[] = []
  const skipped: string[] = []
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
  return { stamps, alreadyLabeled, skipped }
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
  for (const stamp of plan.stamps) {
    lines.push(`stamp ${stamp.collection}/${stamp.id} from matter ${stamp.matterId} classification=${stamp.classification}`)
  }
  for (const key of plan.skipped) lines.push(`skip ${key}`)
  return lines.join("\n")
}
