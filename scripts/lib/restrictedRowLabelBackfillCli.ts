/**
 * Operator entry for the restricted-row label stamp. No Firebase import: the script supplies the writer.
 * Dry-run unless argv contains --apply. A second apply of already-stamped rows writes nothing.
 * Real-project apply also needs a confirmation token. Writes go out in batches with one audit line each.
 * A resume cursor skips the prefix already reported, and a re-run is safe because each stamp re-reads the row.
 */
import {
  formatRestrictedRowLabelDryRun,
  planRestrictedRowLabelBackfill,
  restrictedLabelCountsByCollection,
  restrictedLabelPlanDigest,
  RESTRICTED_ROW_COLLECTIONS,
  type RestrictedLabelInput,
  type ObservedRepairStamp,
  type RestrictedLabelPlan,
  type RestrictedLabelStamp,
  type RestrictedRowCollection,
} from "@/platform/persistence/restrictedRowLabelBackfill"
import { currentMarkerBinding } from "./deployMarkerBinding"
import {
  assertRestrictedLabelApplyConfirmed,
  restrictedLabelFlag,
  type RestrictedLabelMarker,
  type RestrictedLabelTarget,
} from "./restrictedRowLabelBackfillTarget"

export const RESTRICTED_LABEL_WRITE_BATCH = 100
export const REPAIR_WRITE_BATCH = 200

const REPAIR_COLLECTIONS = ["document_versions", "committee_outputs"] as const

export type RestrictedLabelCliDeps = {
  load: () => Promise<RestrictedLabelInput>
  stamp: (planned: RestrictedLabelStamp) => Promise<"written" | "skipped">
  stampBatch?: (planned: readonly RestrictedLabelStamp[]) => Promise<{ written: number; skipped: number }>
  stampRepair?: (planned: readonly ObservedRepairStamp[]) => Promise<{ written: number; skipped: number }>
  log?: (line: string) => void
  recordMarker?: (marker: RestrictedLabelMarker) => void
}

export type RestrictedLabelCliOptions = {
  target?: RestrictedLabelTarget
  batchSize?: number
  repairBatchSize?: number
  now?: Date
}

function collectionIndex(collection: string): number {
  return RESTRICTED_ROW_COLLECTIONS.indexOf(collection as RestrictedRowCollection)
}

function sortKey(collection: string, id: string): string {
  return `${String(collectionIndex(collection)).padStart(2, "0")}\t${id}`
}

/** Stable apply order (collection, then id) so a resume cursor is a prefix of that order. */
export function selectRestrictedLabelStamps(
  stamps: readonly RestrictedLabelStamp[],
  resumeAfter: string | undefined
): RestrictedLabelStamp[] {
  const ordered = [...stamps].sort((left, right) => {
    const a = sortKey(left.collection, left.id)
    const b = sortKey(right.collection, right.id)
    if (a < b) return -1
    if (a > b) return 1
    return 0
  })
  if (!resumeAfter) return ordered
  const slash = resumeAfter.indexOf("/")
  if (slash <= 0) throw new Error("resume cursor must be collection/id")
  const collection = resumeAfter.slice(0, slash)
  const id = resumeAfter.slice(slash + 1)
  if (id.length === 0) throw new Error("resume cursor must be collection/id")
  if (collectionIndex(collection) < 0) {
    if ((REPAIR_COLLECTIONS as readonly string[]).includes(collection)) return ordered
    throw new Error("resume cursor must name a restricted-row collection")
  }
  const cursor = sortKey(collection, id)
  return ordered.filter((stamp) => sortKey(stamp.collection, stamp.id) > cursor)
}

function repairSortKey(collection: string, id: string): string {
  const index = REPAIR_COLLECTIONS.indexOf(collection as (typeof REPAIR_COLLECTIONS)[number])
  return `${String(index).padStart(2, "0")}\t${id}`
}

/** A repair cursor skips the repair prefix already logged. A main-stamp cursor leaves the repair set intact. */
export function selectObservedRepairStamps(
  stamps: readonly ObservedRepairStamp[],
  resumeAfter: string | undefined
): ObservedRepairStamp[] {
  const ordered = [...stamps].sort((left, right) => {
    const a = repairSortKey(left.collection, left.id)
    const b = repairSortKey(right.collection, right.id)
    if (a < b) return -1
    if (a > b) return 1
    return 0
  })
  if (!resumeAfter) return ordered
  const slash = resumeAfter.indexOf("/")
  if (slash <= 0) return ordered
  const collection = resumeAfter.slice(0, slash)
  const id = resumeAfter.slice(slash + 1)
  if (!(REPAIR_COLLECTIONS as readonly string[]).includes(collection) || id.length === 0) return ordered
  const cursor = repairSortKey(collection, id)
  return ordered.filter((stamp) => repairSortKey(stamp.collection, stamp.id) > cursor)
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new Error("batch size must be at least 1")
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

function markerProjectId(target: RestrictedLabelTarget, argv: readonly string[]): string {
  if (target.mode === "project") return target.projectId
  return restrictedLabelFlag(argv, "--project") ?? "emulator"
}

function markerFor(
  target: RestrictedLabelTarget,
  argv: readonly string[],
  kind: RestrictedLabelMarker["kind"],
  view: RestrictedLabelPlan,
  written: number,
  skipped: number,
  batches: number,
  now: Date,
  pending = view.stamps.length
): RestrictedLabelMarker {
  return {
    kind,
    mode: target.mode,
    projectId: markerProjectId(target, argv),
    pending,
    written,
    skipped,
    unlabeled: view.unlabeled.length,
    batches,
    byCollection: restrictedLabelCountsByCollection(view),
    ...currentMarkerBinding(restrictedLabelPlanDigest(view), now),
  }
}

function observedUnlabeled(plan: RestrictedLabelPlan): number {
  return plan.observed.document_versions.unlabeled + plan.observed.committee_outputs.unlabeled
}

/** 1 when a row was skipped or cannot be labelled. --expect-zero also fails while any stamp remains. */
export function restrictedLabelExitCode(
  plan: RestrictedLabelPlan,
  writerSkipped: number,
  expectZero: boolean
): number {
  const cantLabel = plan.skipped.length + observedUnlabeled(plan) + writerSkipped
  if (cantLabel > 0) return 1
  if (expectZero && (plan.stamps.length > 0 || plan.unlabeled.length > 0)) return 1
  return 0
}

export async function runRestrictedRowLabelBackfill(
  argv: readonly string[],
  deps: RestrictedLabelCliDeps,
  options: RestrictedLabelCliOptions = {}
): Promise<number> {
  const target = options.target ?? { mode: "emulator" }
  assertRestrictedLabelApplyConfirmed(argv, target)
  const resume = restrictedLabelFlag(argv, "--resume-after")
  if (argv.includes("--resume-after") && !resume) throw new Error("resume cursor must be collection/id")
  selectRestrictedLabelStamps([], resume)
  const log = deps.log ?? ((line: string) => console.log(line))
  const batchSize = options.batchSize ?? RESTRICTED_LABEL_WRITE_BATCH
  const repairBatchSize = options.repairBatchSize ?? REPAIR_WRITE_BATCH
  const now = options.now ?? new Date()
  const plan = planRestrictedRowLabelBackfill(await deps.load(), {
    repairObserved: argv.includes("--repair-observed"),
  })
  const selected = selectRestrictedLabelStamps(plan.stamps, resume)
  const view: RestrictedLabelPlan = { ...plan, stamps: selected }
  const expectZero = argv.includes("--expect-zero")
  if (!argv.includes("--apply")) {
    log(formatRestrictedRowLabelDryRun(view))
    log(
      `[backfill-restricted-row-labels] summary stamps=${plan.stamps.length} alreadyLabeled=${plan.alreadyLabeled.length} skipped=${plan.skipped.length} unlabeled=${plan.unlabeled.length}`
    )
    deps.recordMarker?.(markerFor(target, argv, "restricted-row-label-verify", plan, 0, plan.skipped.length, 0, now))
    return restrictedLabelExitCode(plan, 0, expectZero)
  }
  const batches = chunk(selected, batchSize)
  let written = 0
  let stampWritten = 0
  let skipped = 0
  if (batches.length === 0) {
    log("[backfill-restricted-row-labels] audit batch=0 size=0 written=0 skipped=0 resumeAfter=-")
  }
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index] ?? []
    let batchWritten = 0
    let batchSkipped = 0
    if (deps.stampBatch) {
      const result = await deps.stampBatch(batch)
      batchWritten = result.written
      batchSkipped = result.skipped
    } else {
      for (const planned of batch) {
        const result = await deps.stamp(planned)
        if (result === "written") batchWritten += 1
        else batchSkipped += 1
      }
    }
    written += batchWritten
    stampWritten += batchWritten
    skipped += batchSkipped
    const last = batch[batch.length - 1]
    const cursor = last ? `${last.collection}/${last.id}` : "-"
    log(
      `[backfill-restricted-row-labels] audit batch=${index + 1} size=${batch.length} written=${batchWritten} skipped=${batchSkipped} resumeAfter=${cursor}`
    )
  }
  const repairSelected = selectObservedRepairStamps(plan.repairStamps, resume)
  const repairBatches = chunk(repairSelected, repairBatchSize)
  for (let index = 0; index < repairBatches.length; index += 1) {
    const batch = repairBatches[index] ?? []
    const last = batch[batch.length - 1]
    const cursor = last ? `${last.collection}/${last.id}` : "-"
    if (!deps.stampRepair) {
      skipped += batch.length
      log(
        `[backfill-restricted-row-labels] audit batch=repair-${index + 1} size=${batch.length} written=0 skipped=${batch.length} resumeAfter=${cursor}`
      )
      continue
    }
    const repaired = await deps.stampRepair(batch)
    written += repaired.written
    skipped += repaired.skipped
    log(
      `[backfill-restricted-row-labels] audit batch=repair-${index + 1} size=${batch.length} written=${repaired.written} skipped=${repaired.skipped} resumeAfter=${cursor}`
    )
  }
  log(`[backfill-restricted-row-labels] apply written=${written} skipped=${skipped}`)
  const skippedTotal = plan.skipped.length + skipped
  log(
    `[backfill-restricted-row-labels] summary stamps=${plan.stamps.length} alreadyLabeled=${plan.alreadyLabeled.length} skipped=${skippedTotal} unlabeled=${plan.unlabeled.length} written=${written}`
  )
  const pendingAfter = Math.max(0, plan.stamps.length - stampWritten)
  deps.recordMarker?.(
    markerFor(target, argv, "restricted-row-label-apply", plan, written, skippedTotal, batches.length, now, pendingAfter)
  )
  return restrictedLabelExitCode(plan, skipped, expectZero)
}
