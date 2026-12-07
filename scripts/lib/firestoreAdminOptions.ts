/**
 * Credential for a Firestore Admin app.
 * GOOGLE_APPLICATION_CREDENTIALS is loaded with cert(), which does not fall
 * through to the gcloud ADC file or the metadata server. Application Default
 * Credentials run only when --allow-adc is present. Emulator mode sets
 * METADATA_SERVER_DETECTION=none and passes no credential.
 */
import { readFileSync } from "node:fs"
import { applicationDefault, cert, type Credential } from "firebase-admin/app"
import { assertRealProjectCredential, suppressEmulatorMetadataLookup } from "./restrictedRowLabelBackfillAdmin"

export function firestoreCredential(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Credential | undefined {
  suppressEmulatorMetadataLookup(env)
  const host = env.FIRESTORE_EMULATOR_HOST
  if (typeof host === "string" && host.trim().length > 0) return undefined
  assertRealProjectCredential(env, argv)
  const file = env.GOOGLE_APPLICATION_CREDENTIALS
  if (typeof file === "string" && file.trim().length > 0) {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object") {
      throw new Error("backfill-restricted-row-labels refuses a real project with no explicit credential")
    }
    return cert(parsed as Parameters<typeof cert>[0])
  }
  if (argv.includes("--allow-adc")) return applicationDefault()
  throw new Error("backfill-restricted-row-labels refuses a real project with no explicit credential")
}
