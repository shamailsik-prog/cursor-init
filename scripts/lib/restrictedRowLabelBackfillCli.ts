/**
 * Operator entry for the restricted-row label stamp. No Firebase import: the script supplies the writer.
 * Dry-run unless argv contains --apply. A second apply of already-stamped rows writes nothing.
 */
import {
  formatRestrictedRowLabelDryRun,
  planRestrictedRowLabelBackfill,
  type RestrictedLabelInput,
  type RestrictedLabelStamp,
} from "@/platform/persistence/restrictedRowLabelBackfill"

export type RestrictedLabelCliDeps = {
  load: () => Promise<RestrictedLabelInput>
  stamp: (planned: RestrictedLabelStamp) => Promise<"written" | "skipped">
  log?: (line: string) => void
}

export async function runRestrictedRowLabelBackfill(
  argv: readonly string[],
  deps: RestrictedLabelCliDeps
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const plan = planRestrictedRowLabelBackfill(await deps.load())
  if (!argv.includes("--apply")) {
    log(formatRestrictedRowLabelDryRun(plan))
    return 0
  }
  let written = 0
  let skipped = 0
  for (const planned of plan.stamps) {
    const result = await deps.stamp(planned)
    if (result === "written") written += 1
    else skipped += 1
  }
  log(`[backfill-restricted-row-labels] apply written=${written} skipped=${skipped}`)
  return 0
}
