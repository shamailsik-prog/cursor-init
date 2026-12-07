/**
 * Shared refusal order for a project-mode marker. The marker's mode is already
 * known from the file. This does not read FIRESTORE_EMULATOR_HOST to decide mode.
 * Emulator hosts, a reused nonce, a missing Admin credential, and a dirty
 * worktree all refuse before initializeApp.
 */
import { assertCleanWorktree } from "./deployMarkerBinding"
import { nonceIsUsed } from "./markerNonceLedger"
import { emulatorHostSet } from "./projectMarkerGuard"
import { assertRealProjectCredential } from "./restrictedRowLabelBackfillAdmin"

export type ProjectAuthorisationBlock = "emulator" | "nonce" | "credential" | "dirty"

export function projectAuthorisationBlock(
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
  markerPath: string,
  nonce: string
): ProjectAuthorisationBlock | null {
  if (emulatorHostSet(env)) return "emulator"
  if (nonceIsUsed(markerPath, nonce)) return "nonce"
  try {
    assertRealProjectCredential(env, argv)
  } catch {
    return "credential"
  }
  try {
    assertCleanWorktree()
  } catch {
    return "dirty"
  }
  return null
}

export function markerNonceOf(raw: string): string {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object") return ""
  const nonce = (parsed as { nonce?: unknown }).nonce
  return typeof nonce === "string" ? nonce : ""
}
