/**
 * Firm for a console call.
 *
 * The verified ID-token claim `firmId` is authoritative: the session gate
 * refuses a different `X-Firm-Id` with FIRM_MISMATCH. Tenancy is the fallback
 * only when that claim is missing. A membership list is used only when every
 * row names the same firm. Nothing here invents `firmA`.
 */

export type ActingFirmSource = "claims" | "memberships" | "none"

export type ActingFirm = {
  firmId: string | null
  source: ActingFirmSource
}

function firmIdString(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

export function firmIdFromVerifiedClaims(
  claims: Record<string, unknown> | null | undefined
): string | null {
  if (!claims) return null
  return firmIdString(claims.firmId)
}

/** Firm named by a tenancy session or memberships payload, or null. */
export function firmIdFromTenancyPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null
  const body = payload as Record<string, unknown>
  const session = body.session
  if (session && typeof session === "object") {
    const fromSession = firmIdString((session as Record<string, unknown>).firmId)
    if (fromSession) return fromSession
    const user = (session as Record<string, unknown>).user
    if (user && typeof user === "object") {
      const fromUser = firmIdString((user as Record<string, unknown>).firmId)
      if (fromUser) return fromUser
    }
  }
  const reference = body.sessionReference
  if (reference && typeof reference === "object") {
    const fromReference = firmIdString((reference as Record<string, unknown>).firmId)
    if (fromReference) return fromReference
  }
  if (!Array.isArray(body.items) || body.items.length === 0) return null
  const firms = new Set<string>()
  for (const item of body.items) {
    if (!item || typeof item !== "object") continue
    const firmId = firmIdString((item as Record<string, unknown>).firmId)
    if (firmId) firms.add(firmId)
  }
  if (firms.size !== 1) return null
  return [...firms][0] ?? null
}

export function resolveActingFirm(input: {
  claims?: Record<string, unknown> | null
  tenancy?: unknown
}): ActingFirm {
  const fromClaims = firmIdFromVerifiedClaims(input.claims)
  if (fromClaims) return { firmId: fromClaims, source: "claims" }
  const fromTenancy = firmIdFromTenancyPayload(input.tenancy)
  if (fromTenancy) return { firmId: fromTenancy, source: "memberships" }
  return { firmId: null, source: "none" }
}
