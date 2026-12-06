/**
 * Exit 0 only when the convert-backfill marker is a real-project re-dry-run
 * with pending 0 and blocked 0. The reason is a fixed word. The file body is not printed.
 */
import { readFileSync } from "node:fs"
import { assessConvertCopyMarker } from "./lib/convertCopyBackfillMarker"
import { restrictedLabelFlag } from "./lib/restrictedRowLabelBackfillTarget"

const projectId = restrictedLabelFlag(process.argv.slice(2), "--project")
const markerPath = restrictedLabelFlag(process.argv.slice(2), "--marker")
if (!projectId || !markerPath) {
  console.error("convert backfill marker refused: missing")
  process.exit(1)
}

let raw: string
try {
  raw = readFileSync(markerPath, "utf8")
} catch {
  console.error("convert backfill marker refused: missing")
  process.exit(1)
}

const decision = assessConvertCopyMarker(raw, projectId)
if (!decision.ok) {
  console.error(`convert backfill marker refused: ${decision.reason}`)
  process.exit(1)
}
