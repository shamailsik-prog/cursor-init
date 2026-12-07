/**
 * Stamp classification onto legacy matter_members, follow_ups, intimation_register,
 * propositions and routing_queue rows from their matter, onto clients from the
 * same-firm entity and the strictest matter that names the client, and onto jobs
 * from the same-firm document
 * (platform/persistence/restrictedRowLabelBackfill.ts).
 * document_versions and committee_outputs are counted in the dry-run and not written,
 * unless --repair-observed is set. That flag fills a label from the same-firm document
 * or matter. A row with no such source stays unlabeled and the process exits 1.
 * A missing label is filled. A stored label below the matter is raised. A label at or
 * above the matter is left.
 *
 * Dry-run by default. It reports the count it would change in each collection and writes nothing.
 * The process exits 1 when any row is skipped or cannot be labelled, and prints a summary line.
 * --expect-zero is the re-dry-run: it also exits 1 while any stamp remains.
 * Pass --apply to write. On a real project, --apply also needs --confirm set to the same
 * project id. A production dry-run needs that same --confirm. Writes are batched. Each
 * batch logs one audit line and a resume cursor.
 *
 * Emulator mode accepts only 127.0.0.1, localhost, or ::1, and refuses when
 * GOOGLE_APPLICATION_CREDENTIALS is set. A real project needs that variable or
 * --allow-adc. Without --allow-adc the key file is loaded with cert() and the
 * gcloud ADC file and the metadata server are not used. A project-mode run also
 * refuses an emulator host and a dirty worktree before initializeApp.
 * Real-project mode requires --project. The id must be the staging project in
 * infra/deploy-manifest.json. The production id also needs --allow-production.
 * Any other id is refused. Repair writes re-read the row, skip a stored label,
 * and commit at most 200 rows per transaction.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run backfill:restricted-row-labels -- [--apply]
 *   npm run backfill:restricted-row-labels -- --project sikander-legal-os-stg
 *   npm run backfill:restricted-row-labels -- --project sikander-legal-os-stg --apply --confirm sikander-legal-os-stg --marker /path/marker.json
 */
import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { assertCleanWorktree } from "./lib/deployMarkerBinding"
import { firestoreCredential } from "./lib/firestoreAdminOptions"
import { assertProjectMarkerOfflineFromEmulator } from "./lib/projectMarkerGuard"
import {
  assertRealProjectCredential,
  readRestrictedLabelRows,
  stampObservedRepairBatch,
  stampRestrictedRowLabel,
  stampRestrictedRowLabelBatch,
} from "./lib/restrictedRowLabelBackfillAdmin"
import { runRestrictedRowLabelBackfill } from "./lib/restrictedRowLabelBackfillCli"
import {
  assertRestrictedLabelApplyConfirmed,
  assertRestrictedLabelProductionConfirmed,
  resolveRestrictedLabelTarget,
  restrictedLabelFlag,
  writeRestrictedLabelMarker,
} from "./lib/restrictedRowLabelBackfillTarget"

async function main(argv: string[]): Promise<void> {
  const target = resolveRestrictedLabelTarget(argv)
  if (target.mode === "project") assertProjectMarkerOfflineFromEmulator()
  assertRestrictedLabelProductionConfirmed(argv, target)
  assertRestrictedLabelApplyConfirmed(argv, target)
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
  process.exitCode = await runRestrictedRowLabelBackfill(
    argv,
    {
      load: () => readRestrictedLabelRows(db as never),
      stamp: (planned) => stampRestrictedRowLabel(db as never, planned),
      stampBatch: (planned) => stampRestrictedRowLabelBatch(db as never, planned),
      stampRepair: (planned) => stampObservedRepairBatch(db as never, planned),
      recordMarker: markerPath ? (marker) => writeRestrictedLabelMarker(markerPath, marker) : undefined,
    },
    { target }
  )
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error("[backfill-restricted-row-labels] failed", err)
  process.exitCode = 1
})
