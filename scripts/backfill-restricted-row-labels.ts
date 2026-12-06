/**
 * Stamp classification onto legacy matter_members, follow_ups, intimation_register,
 * propositions and routing_queue rows from their matter
 * (platform/persistence/restrictedRowLabelBackfill.ts).
 * A missing label is filled. A stored label below the matter is raised. A label at or
 * above the matter is left.
 *
 * Dry-run by default; pass --apply to write. Idempotent. Refuses unless
 * FIRESTORE_EMULATOR_HOST is set, before any app is initialized, so this command
 * never writes a real project.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run backfill:restricted-row-labels -- [--apply]
 *
 * NOT run as part of this change. Run the stamp before deploying the firestore.rules that
 * require a label on matter_members lists.
 */
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import {
  assertRestrictedLabelEmulator,
  readRestrictedLabelRows,
  stampRestrictedRowLabel,
} from "./lib/restrictedRowLabelBackfillAdmin"
import { runRestrictedRowLabelBackfill } from "./lib/restrictedRowLabelBackfillCli"

async function main(argv: string[]): Promise<void> {
  assertRestrictedLabelEmulator()
  const projectFlag = argv.indexOf("--project")
  const projectId = projectFlag >= 0 ? argv[projectFlag + 1] : undefined
  const app = initializeApp({
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
    ...(projectId ? { projectId } : {}),
  })
  const db = getFirestore(app)
  process.exitCode = await runRestrictedRowLabelBackfill(argv, {
    load: () => readRestrictedLabelRows(db as never),
    stamp: (planned) => stampRestrictedRowLabel(db as never, planned),
  })
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error("[backfill-restricted-row-labels] failed", err)
  process.exitCode = 1
})
