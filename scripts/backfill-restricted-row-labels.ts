/**
 * Stamp a missing classification onto legacy matter_members, follow_ups and intimation_register
 * rows from their matter (platform/persistence/restrictedRowLabelBackfill.ts).
 * A stored label is never replaced.
 *
 * Dry-run by default; pass --apply to write. Idempotent. Credentials come from the environment
 * (GOOGLE_APPLICATION_CREDENTIALS or FIRESTORE_EMULATOR_HOST), never from this file.
 *
 *   npm run backfill:restricted-row-labels -- [--apply] [--project <id>]
 *
 * NOT run as part of this change. Run the stamp before deploying the firestore.rules that
 * require a label on matter_members lists.
 */
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { readRestrictedLabelRows, stampRestrictedRowLabel } from "./lib/restrictedRowLabelBackfillAdmin"
import { runRestrictedRowLabelBackfill } from "./lib/restrictedRowLabelBackfillCli"

async function main(argv: string[]): Promise<void> {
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
