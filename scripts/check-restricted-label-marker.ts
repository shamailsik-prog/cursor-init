/**
 * Exit 0 only when the marker authorises a Firestore rules deploy for --project.
 * The mode is the mode in the file. An emulator host does not retarget the read.
 * Static binding is checked first. A passing file is then checked by re-running
 * the dry-run against the named project. Pending, skipped, and unlabeled must
 * all be 0, and the plan digest must match. A nonce authorises once.
 * The reason is a fixed word. The file body is not printed.
 */
import { readFileSync } from "node:fs"
import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { planRestrictedRowLabelBackfill, restrictedLabelPlanDigest } from "@/platform/persistence/restrictedRowLabelBackfill"
import { currentMarkerContext } from "./lib/deployMarkerBinding"
import { projectAuthorisationBlock, markerNonceOf } from "./lib/authorizeProjectMarker"
import { firestoreCredential } from "./lib/firestoreAdminOptions"
import { recordUsedNonce } from "./lib/markerNonceLedger"
import { readRestrictedLabelRows } from "./lib/restrictedRowLabelBackfillAdmin"
import {
  assessRestrictedLabelMarker,
  assessRestrictedLabelMarkerStatic,
  restrictedLabelFlag,
} from "./lib/restrictedRowLabelBackfillTarget"

const argv = process.argv.slice(2)
const projectId = restrictedLabelFlag(argv, "--project")
const markerPath = restrictedLabelFlag(argv, "--marker")
if (!projectId || !markerPath) {
  console.error("restricted-row label marker refused: missing")
  process.exit(1)
}
const namedProject: string = projectId
const markerFile: string = markerPath

let raw: string
try {
  raw = readFileSync(markerPath, "utf8")
} catch {
  console.error("restricted-row label marker refused: missing")
  process.exit(1)
}

const context = { ...currentMarkerContext(), projectId: namedProject }
const preliminary = assessRestrictedLabelMarkerStatic(raw, context)
if (!preliminary.ok) {
  console.error(`restricted-row label marker refused: ${preliminary.reason}`)
  process.exit(1)
}
if (argv.includes("--static")) process.exit(0)

const blocked = projectAuthorisationBlock(process.env, argv, markerFile, markerNonceOf(raw))
if (blocked) {
  console.error(`restricted-row label marker refused: ${blocked}`)
  process.exit(1)
}

async function main(): Promise<void> {
  const credential = firestoreCredential(argv)
  const app = initializeApp({
    ...(credential ? { credential } : {}),
    projectId: namedProject,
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
  recordUsedNonce(markerFile, markerNonceOf(raw))
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : ""
  if (message.includes("explicit credential") || message.includes("real credential")) {
    console.error("restricted-row label marker refused: credential")
    process.exit(1)
  }
  if (message.includes("dirty worktree")) {
    console.error("restricted-row label marker refused: dirty")
    process.exit(1)
  }
  if (message.includes("emulator host") || message.includes("loopback") || message.includes("allowlist") || message.includes("production") || message.includes("confirm")) {
    console.error("restricted-row label marker refused: project")
    process.exit(1)
  }
  console.error("restricted-row label marker refused: live")
  process.exit(1)
})
