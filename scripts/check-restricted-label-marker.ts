/**
 * Exit 0 only when the marker authorises a Firestore rules deploy for --project.
 * Static binding is checked first. A passing file is then checked by re-running
 * the dry-run. Pending, skipped, and unlabeled must all be 0, and the plan digest
 * must match. The reason is a fixed word. The file body is not printed.
 */
import { readFileSync } from "node:fs"
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { planRestrictedRowLabelBackfill, restrictedLabelPlanDigest } from "@/platform/persistence/restrictedRowLabelBackfill"
import { currentMarkerContext } from "./lib/deployMarkerBinding"
import { assertRealProjectCredential, readRestrictedLabelRows } from "./lib/restrictedRowLabelBackfillAdmin"
import {
  assessRestrictedLabelMarker,
  assessRestrictedLabelMarkerStatic,
  resolveRestrictedLabelTarget,
  restrictedLabelFlag,
} from "./lib/restrictedRowLabelBackfillTarget"

const argv = process.argv.slice(2)
const projectId = restrictedLabelFlag(argv, "--project")
const markerPath = restrictedLabelFlag(argv, "--marker")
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

const context = { ...currentMarkerContext(), projectId }
const preliminary = assessRestrictedLabelMarkerStatic(raw, context)
if (!preliminary.ok) {
  console.error(`restricted-row label marker refused: ${preliminary.reason}`)
  process.exit(1)
}
if (argv.includes("--static")) process.exit(0)

async function main(): Promise<void> {
  resolveRestrictedLabelTarget(argv)
  assertRealProjectCredential()
  const app = initializeApp({
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
    ...(projectId ? { projectId } : {}),
  })
  const plan = planRestrictedRowLabelBackfill(await readRestrictedLabelRows(getFirestore(app) as never))
  const decision = assessRestrictedLabelMarker(raw, {
    ...context,
    live: {
      pending: plan.stamps.length,
      skipped: plan.skipped.length,
      unlabeled: plan.unlabeled.length,
      planDigest: restrictedLabelPlanDigest(plan),
    },
  })
  if (!decision.ok) {
    console.error(`restricted-row label marker refused: ${decision.reason}`)
    process.exit(1)
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : ""
  if (message.includes("explicit credential") || message.includes("real credential")) {
    console.error("restricted-row label marker refused: credential")
    process.exit(1)
  }
  if (message.includes("loopback") || message.includes("allowlist") || message.includes("production") || message.includes("confirm")) {
    console.error("restricted-row label marker refused: project")
    process.exit(1)
  }
  console.error("restricted-row label marker refused: live")
  process.exit(1)
})
