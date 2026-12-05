/**
 * Firebase emits `onAuthStateChanged` only when the uid changes.
 * Signing in again as the current user resolves the credential and then
 * stays silent, so that path has to apply the session itself.
 *
 * A switch attempted while a session already exists must not raise the
 * initial-load flag. That flag unmounts /ops, and a failed switch would
 * then lose its error.
 */

/** True when the auth listener will not run and the caller must apply the user. */
export function signInNeedsLocalApply(previousUid: string | null, nextUid: string): boolean {
  return previousUid !== null && previousUid === nextUid
}

/** True only for the first sign-in, when there is no session to keep on screen. */
export function signInBlocksInitialLoad(previousUid: string | null): boolean {
  return previousUid === null
}
