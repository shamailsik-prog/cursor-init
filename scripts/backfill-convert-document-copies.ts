/**
 * Convert backfill. Copies of a document that was attached to a matter can still
 * store matterId null. This writes the document's current matterId onto those
 * copies (workflow, events, versions, jobs, OCR, evidence, custody, committee
 * outputs, and audit rows), the same set writeDocumentMatterCopies updates.
 *
 * Dry-run by default. Pass --apply to write. On a real project, --apply also
 * needs --confirm set to the same project id. --expect-zero is the re-dry-run:
 * it exits 1 unless pending and blocked are both 0.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run backfill:convert-document-copies
 *   npm run backfill:convert-document-copies -- --project sikander-legal-os-stg --expect-zero --marker /path/marker.json
 *   npm run backfill:convert-document-copies -- --project sikander-legal-os-stg --apply --confirm sikander-legal-os-stg
 */
import { applicationDefault, initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { readConvertCopyRows, stampConvertCopyBatch } from "./lib/convertCopyBackfillAdmin"
import { runConvertCopyBackfill } from "./lib/convertCopyBackfillCli"
import { writeConvertCopyMarker } from "./lib/convertCopyBackfillMarker"
import {
  assertRestrictedLabelApplyConfirmed,
  resolveRestrictedLabelTarget,
  restrictedLabelFlag,
} from "./lib/restrictedRowLabelBackfillTarget"

const SCRIPT = "backfill-convert-document-copies"

async function main(argv: string[]): Promise<void> {
  const target = resolveRestrictedLabelTarget(argv, process.env, undefined, SCRIPT)
  assertRestrictedLabelApplyConfirmed(argv, target, SCRIPT)
  const projectId = restrictedLabelFlag(argv, "--project")
  const markerPath = restrictedLabelFlag(argv, "--marker")
  const app = initializeApp({
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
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
