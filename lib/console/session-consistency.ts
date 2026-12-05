/**
 * A console session is one commit: the user on screen, the bearer, and the
 * firm. A token refresh that finishes after a newer sign-in must be dropped.
 */

export function idTokenUid(idToken: string): string | null {
  const part = idToken.split(".")[1]
  if (!part) return null
  try {
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4)
    const json = JSON.parse(atob(padded)) as { user_id?: unknown; sub?: unknown }
    const uid = json.user_id ?? json.sub
    return typeof uid === "string" && uid !== "" ? uid : null
  } catch {
    return null
  }
}

export function sessionIsConsistent(userUid: string | null | undefined, idToken: string | null): boolean {
  if (!userUid || !idToken) return false
  return idTokenUid(idToken) === userUid
}

/** True only for the refresh that is still the latest and still the signed-in uid. */
export function shouldCommitSession(input: {
  generation: number
  currentGeneration: number
  currentUid: string | null
  resultUid: string
}): boolean {
  return input.generation === input.currentGeneration && input.currentUid === input.resultUid
}
