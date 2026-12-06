/**
 * Exit 0 only when the convert marker authorises a Firestore rules deploy.
 * Static binding is checked first. A passing file is then checked by re-running
 * the dry-run. Pending and blocked must be 0, left must match the live plan,
 * and the plan digest must match. The reason is a fixed word. The file body is not printed.
 */
import { readFileSync } from "node:fs"
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { convertCopyPlanDigest, planConvertCopyBackfill } from "@/platform/persistence/convertCopyBackfill"
import { currentMarkerContext } from "./lib/deployMarkerBinding"
import { readConvertCopyRows } from "./lib/convertCopyBackfillAdmin"
import { assessConvertCopyMarker, assessConvertCopyMarkerStatic } from "./lib/convertCopyBackfillMarker"
import { assertRealProjectCredential } from "./lib/restrictedRowLabelBackfillAdmin"
import { resolveRestrictedLabelTarget, restrictedLabelFlag } from "./lib/restrictedRowLabelBackfillTarget"

const SCRIPT = "backfill-convert-document-copies"
const argv = process.argv.slice(2)
const projectId = restrictedLabelFlag(argv, "--project")
const markerPath = restrictedLabelFlag(argv, "--marker")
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

const context = { ...currentMarkerContext(), projectId }
const preliminary = assessConvertCopyMarkerStatic(raw, context)
if (!preliminary.ok) {
  console.error(`convert backfill marker refused: ${preliminary.reason}`)
  process.exit(1)
}
if (argv.includes("--static")) process.exit(0)

async function main(): Promise<void> {
  resolveRestrictedLabelTarget(argv, process.env, undefined, SCRIPT)
  assertRealProjectCredential()
  const app = initializeApp({
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
    ...(projectId ? { projectId } : {}),
  })
  const plan = planConvertCopyBackfill(await readConvertCopyRows(getFirestore(app) as never))
  const decision = assessConvertCopyMarker(raw, {
    ...context,
    live: {
      pending: plan.stamps.length,
      blocked: plan.blocked.length,
      left: plan.left.length,
      planDigest: convertCopyPlanDigest(plan),
    },
  })
  if (!decision.ok) {
    console.error(`convert backfill marker refused: ${decision.reason}`)
    process.exit(1)
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : ""
  if (message.includes("explicit credential") || message.includes("real credential")) {
    console.error("convert backfill marker refused: credential")
    process.exit(1)
  }
  if (message.includes("loopback") || message.includes("allowlist") || message.includes("production") || message.includes("confirm")) {
    console.error("convert backfill marker refused: project")
    process.exit(1)
  }
  console.error("convert backfill marker refused: live")
  process.exit(1)
})
