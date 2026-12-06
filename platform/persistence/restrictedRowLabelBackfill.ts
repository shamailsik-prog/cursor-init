/**
 * Stamp a missing classification onto matter_members, follow_ups and intimation_register
 * from the row's same-firm matter. A stored label is left as it is. A row with no matter,
 * a missing matter, a matter with no label, or a firm mismatch is skipped.
 */
import { isClassification, type Classification } from "@/platform/p1/types"

export const RESTRICTED_ROW_COLLECTIONS = ["matter_members", "follow_ups", "intimation_register"] as const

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
}

function rowKey(collection: RestrictedRowCollection, id: string): string {
  return `${collection}/${id}`
}

function absentLabel(value: unknown): boolean {
  return value === undefined || value === null || value === ""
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
  ]
  for (const [collection, rows] of groups) {
    for (const row of rows) {
      const key = rowKey(collection, row.id)
      const stored = row.data.classification
      if (isClassification(stored)) {
        alreadyLabeled.push(key)
        continue
      }
      if (!absentLabel(stored)) {
        skipped.push(key)
        continue
      }
      const matterId = row.data.matterId
      if (typeof matterId !== "string" || matterId.length === 0) {
        skipped.push(key)
        continue
      }
      const matter = matters.get(matterId)
      const matterLabel = matter?.classification
      const matterFirm = matter?.firmId
      const rowFirm = row.data.firmId
      if (
        !matter ||
        !isClassification(matterLabel) ||
        typeof matterFirm !== "string" ||
        matterFirm.length === 0 ||
        matterFirm !== rowFirm
      ) {
        skipped.push(key)
        continue
      }
      stamps.push({ collection, id: row.id, matterId, classification: matterLabel })
    }
  }
  return { stamps, alreadyLabeled, skipped }
}

export function formatRestrictedRowLabelDryRun(plan: RestrictedLabelPlan): string {
  const lines = [
    `[backfill-restricted-row-labels] dry-run stamps=${plan.stamps.length} alreadyLabeled=${plan.alreadyLabeled.length} skipped=${plan.skipped.length}`,
  ]
  for (const stamp of plan.stamps) {
    lines.push(`stamp ${stamp.collection}/${stamp.id} from matter ${stamp.matterId} classification=${stamp.classification}`)
  }
  for (const key of plan.skipped) lines.push(`skip ${key}`)
  return lines.join("\n")
}
