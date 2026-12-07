/**
 * Operator entry for the convert backfill. Dry-run unless argv contains --apply.
 * --expect-zero is the re-dry-run: pending and blocked must both be 0.
 * A blocked row (no safe matter id) exits 1 on every run and is printed in the summary.
 */
import {
  CONVERT_COPY_COLLECTIONS,
  convertCopyPlanDigest,
  formatConvertCopyDryRun,
  planConvertCopyBackfill,
  type ConvertCopyCollection,
  type ConvertCopyInput,
  type ConvertCopyPlan,
  type ConvertCopyStamp,
} from "@/platform/persistence/convertCopyBackfill"
import { currentMarkerBinding } from "./deployMarkerBinding"
import { restrictedLabelFlag, type RestrictedLabelTarget } from "./restrictedRowLabelBackfillTarget"
import type { ConvertCopyMarker } from "./convertCopyBackfillMarker"

export const CONVERT_COPY_WRITE_BATCH = 100

export type ConvertCopyCliDeps = {
  load: () => Promise<ConvertCopyInput>
  stampBatch: (planned: readonly ConvertCopyStamp[]) => Promise<{ written: number; blocked: number }>
  log?: (line: string) => void
  recordMarker?: (marker: ConvertCopyMarker) => void
}

function collectionIndex(collection: string): number {
  return CONVERT_COPY_COLLECTIONS.indexOf(collection as ConvertCopyCollection)
}

function sortKey(collection: string, id: string): string {
  return `${String(collectionIndex(collection)).padStart(2, "0")}\t${id}`
}

export function selectConvertCopyStamps(stamps: readonly ConvertCopyStamp[], resumeAfter: string | undefined): ConvertCopyStamp[] {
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
  if (collectionIndex(collection) < 0 || id.length === 0) throw new Error("resume cursor must name a convert-copy collection")
  const cursor = sortKey(collection, id)
  return ordered.filter((stamp) => sortKey(stamp.collection, stamp.id) > cursor)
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

export function convertCopyExitCode(plan: ConvertCopyPlan, writerBlocked: number, expectZero: boolean): number {
  if (plan.blocked.length + writerBlocked > 0) return 1
  if (expectZero && (plan.stamps.length > 0 || plan.left.length > 0)) return 1
  return 0
}

export async function runConvertCopyBackfill(
  argv: readonly string[],
  deps: ConvertCopyCliDeps,
  options: { target?: RestrictedLabelTarget; batchSize?: number } = {}
): Promise<number> {
  const target = options.target ?? { mode: "emulator" }
  const resume = restrictedLabelFlag(argv, "--resume-after")
  if (argv.includes("--resume-after") && !resume) throw new Error("resume cursor must be collection/id")
  selectConvertCopyStamps([], resume)
  const log = deps.log ?? ((line: string) => console.log(line))
  const batchSize = options.batchSize ?? CONVERT_COPY_WRITE_BATCH
  const plan = planConvertCopyBackfill(await deps.load())
  const selected = selectConvertCopyStamps(plan.stamps, resume)
  const view: ConvertCopyPlan = { ...plan, stamps: selected }
  const expectZero = argv.includes("--expect-zero")
  if (!argv.includes("--apply")) {
    log(formatConvertCopyDryRun(view))
    deps.recordMarker?.({
      kind: "convert-copy-verify",
      mode: target.mode,
      projectId: markerProjectId(target, argv),
      pending: plan.stamps.length,
      written: 0,
      blocked: plan.blocked.length,
      left: plan.left.length,
      batches: 0,
      ...currentMarkerBinding(convertCopyPlanDigest(plan)),
    })
    return convertCopyExitCode(plan, 0, expectZero)
  }
  const batches = chunk(selected, batchSize)
  let written = 0
  let blocked = 0
  if (batches.length === 0) {
    log("[backfill-convert-document-copies] audit batch=0 size=0 written=0 blocked=0 resumeAfter=-")
  }
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index] ?? []
    const result = await deps.stampBatch(batch)
    written += result.written
    blocked += result.blocked
    const last = batch[batch.length - 1]
    const cursor = last ? `${last.collection}/${last.id}` : "-"
    log(
      `[backfill-convert-document-copies] audit batch=${index + 1} size=${batch.length} written=${result.written} blocked=${result.blocked} resumeAfter=${cursor}`
    )
  }
  log(
    `[backfill-convert-document-copies] summary pending=${plan.stamps.length} alreadySet=${plan.alreadySet.length} left=${plan.left.length} blocked=${plan.blocked.length + blocked} written=${written}`
  )
  deps.recordMarker?.({
    kind: "convert-copy-apply",
    mode: target.mode,
    projectId: markerProjectId(target, argv),
    pending: Math.max(0, plan.stamps.length - written),
    written,
    blocked: plan.blocked.length + blocked,
    left: plan.left.length,
    batches: batches.length,
    ...currentMarkerBinding(convertCopyPlanDigest(plan)),
  })
  return convertCopyExitCode(plan, blocked, expectZero)
}
