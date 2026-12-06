/**
 * Stamp classification onto legacy matter_members, follow_ups, intimation_register,
 * propositions and routing_queue rows from their matter, onto clients from the
 * same-firm entity and the strictest matter that names the client, and onto jobs
 * from the same-firm document
 * (platform/persistence/restrictedRowLabelBackfill.ts).
 * document_versions and committee_outputs are counted in the dry-run and not written.
 * A missing label is filled. A stored label below the matter is raised. A label at or
 * above the matter is left.
 *
 * Dry-run by default. It reports the count it would change in each collection and writes nothing.
 * The process exits 1 when any row is skipped or cannot be labelled, and prints a summary line.
 * --expect-zero is the re-dry-run: it also exits 1 while any stamp remains.
 * Pass --apply to write. On a real project, --apply also needs --confirm set to the same
 * project id. Writes are batched. Each batch logs one audit line and a resume cursor.
 *
 * Emulator mode refuses unless FIRESTORE_EMULATOR_HOST is a loopback address, before
 * initializeApp. Real-project mode requires --project. The id must be the staging project
 * in infra/deploy-manifest.json. The production id also needs --allow-production.
 * Any other id is refused. The guard runs before initializeApp.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run backfill:restricted-row-labels -- [--apply]
 *   npm run backfill:restricted-row-labels -- --project sikander-legal-os-stg
 *   npm run backfill:restricted-row-labels -- --project sikander-legal-os-stg --apply --confirm sikander-legal-os-stg --marker /path/marker.json
 */
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import {
  readRestrictedLabelRows,
  stampRestrictedRowLabel,
  stampRestrictedRowLabelBatch,
} from "./lib/restrictedRowLabelBackfillAdmin"
import { runRestrictedRowLabelBackfill } from "./lib/restrictedRowLabelBackfillCli"
import {
  assertRestrictedLabelApplyConfirmed,
  resolveRestrictedLabelTarget,
  restrictedLabelFlag,
  writeRestrictedLabelMarker,
} from "./lib/restrictedRowLabelBackfillTarget"

async function main(argv: string[]): Promise<void> {
  const target = resolveRestrictedLabelTarget(argv)
  assertRestrictedLabelApplyConfirmed(argv, target)
  const projectId = restrictedLabelFlag(argv, "--project")
  const markerPath = restrictedLabelFlag(argv, "--marker")
  const app = initializeApp({
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
    ...(projectId ? { projectId } : {}),
  })
  const db = getFirestore(app)
  process.exitCode = await runRestrictedRowLabelBackfill(
    argv,
    {
      load: () => readRestrictedLabelRows(db as never),
      stamp: (planned) => stampRestrictedRowLabel(db as never, planned),
      stampBatch: (planned) => stampRestrictedRowLabelBatch(db as never, planned),
      recordMarker: markerPath ? (marker) => writeRestrictedLabelMarker(markerPath, marker) : undefined,
    },
    { target }
  )
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error("[backfill-restricted-row-labels] failed", err)
  process.exitCode = 1
})
