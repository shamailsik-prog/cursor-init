/** Refresh a console bearer this long before its exp, so a step does not send a stale token. */
export const BEARER_REFRESH_LEEWAY_MS = 5 * 60 * 1000

function payload(idToken: string): Record<string, unknown> | null {
  const part = idToken.split(".")[1]
  if (!part) return null
  try {
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4)
    const parsed = JSON.parse(atob(padded)) as unknown
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Epoch milliseconds, or null when the token is not a JWT or its exp cannot be read. */
export function bearerExpiryMs(idToken: string): number | null {
  const body = payload(idToken)
  if (!body || typeof body.exp !== "number" || !Number.isFinite(body.exp)) return null
  return body.exp * 1000
}

/**
 * A non-JWT (the unit-test bearer "token") is left alone. A JWT whose exp is
 * missing or inside the leeway is refreshed.
 */
export function bearerNeedsRefresh(idToken: string, now = Date.now()): boolean {
  if (!idToken.includes(".")) return false
  const exp = bearerExpiryMs(idToken)
  if (exp === null) return true
  return exp - now <= BEARER_REFRESH_LEEWAY_MS
}
