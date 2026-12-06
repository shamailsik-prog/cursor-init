/**
 * Exit 0 only when the marker authorises a Firestore rules deploy for --project.
 * The reason is a fixed word. The file body is not printed.
 */
import { readFileSync } from "node:fs"
import { assessRestrictedLabelMarker, restrictedLabelFlag } from "./lib/restrictedRowLabelBackfillTarget"

const projectId = restrictedLabelFlag(process.argv.slice(2), "--project")
const markerPath = restrictedLabelFlag(process.argv.slice(2), "--marker")
if (!projectId || !markerPath) {
  console.error("restricted-row label marker refused: missing")
  process.exit(1)
}

let raw: string
try {
  raw = readFileSync(markerPath, "utf8")
} catch {
  console.error("restricted-row label marker refused: missing")
  process.exit(1)
}

const decision = assessRestrictedLabelMarker(raw, projectId)
if (!decision.ok) {
  console.error(`restricted-row label marker refused: ${decision.reason}`)
  process.exit(1)
}
