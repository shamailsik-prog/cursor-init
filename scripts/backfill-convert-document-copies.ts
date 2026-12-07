/**
 * Convert backfill. Copies of a document that was attached to a matter can still
 * store matterId null. This writes the document's current matterId onto those
 * copies (workflow, events, versions, jobs, OCR, evidence, custody, committee
 * outputs, and audit rows), the same set writeDocumentMatterCopies updates.
 *
 * Dry-run by default. Pass --apply to write. On a real project, --apply also
 * needs --confirm set to the same project id. A production dry-run needs that
 * same --confirm. --expect-zero is the re-dry-run: it exits 1 when pending,
 * blocked, or left is above 0. A marker whose left count is not 0 does not
 * authorise a rules deploy. A project-mode run needs GOOGLE_APPLICATION_CREDENTIALS
 * or --allow-adc, and refuses an emulator host and a dirty worktree.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run backfill:convert-document-copies
 *   npm run backfill:convert-document-copies -- --project sikander-legal-os-stg --expect-zero --marker /path/marker.json
 *   npm run backfill:convert-document-copies -- --project sikander-legal-os-stg --apply --confirm sikander-legal-os-stg
 */
import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { assertCleanWorktree } from "./lib/deployMarkerBinding"
import { firestoreCredential } from "./lib/firestoreAdminOptions"
import { readConvertCopyRows, stampConvertCopyBatch } from "./lib/convertCopyBackfillAdmin"
import { runConvertCopyBackfill } from "./lib/convertCopyBackfillCli"
import { writeConvertCopyMarker } from "./lib/convertCopyBackfillMarker"
import { assertProjectMarkerOfflineFromEmulator } from "./lib/projectMarkerGuard"
import { assertRealProjectCredential } from "./lib/restrictedRowLabelBackfillAdmin"
import {
  assertRestrictedLabelApplyConfirmed,
  assertRestrictedLabelProductionConfirmed,
  resolveRestrictedLabelTarget,
  restrictedLabelFlag,
} from "./lib/restrictedRowLabelBackfillTarget"

const SCRIPT = "backfill-convert-document-copies"

async function main(argv: string[]): Promise<void> {
  const target = resolveRestrictedLabelTarget(argv, process.env, undefined, SCRIPT)
  if (target.mode === "project") assertProjectMarkerOfflineFromEmulator()
  assertRestrictedLabelProductionConfirmed(argv, target, SCRIPT)
  assertRestrictedLabelApplyConfirmed(argv, target, SCRIPT)
  assertRealProjectCredential(process.env, argv)
  if (target.mode === "project") assertCleanWorktree()
  const projectId = restrictedLabelFlag(argv, "--project")
  const markerPath = restrictedLabelFlag(argv, "--marker")
  const credential = firestoreCredential(argv)
  const app = initializeApp({
    ...(credential ? { credential } : {}),
    ...(projectId ? { projectId } : {}),
  })
  const db = getFirestore(app)
  process.exitCode = await runConvertCopyBackfill(
    argv,
    {
      load: () => readConvertCopyRows(db as never),
      stampBatch: (planned) => stampConvertCopyBatch(db as never, planned),
      recordMarker: markerPath ? (marker) => writeConvertCopyMarker(markerPath, marker) : undefined,
    },
    { target }
  )
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error("[backfill-convert-document-copies] failed", err)
  process.exitCode = 1
})
