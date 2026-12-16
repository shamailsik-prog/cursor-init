/**
 * Why the statutes library could not answer. Same reason tokens as the F05 authority adapter, so a
 * gate or viewer can treat corpus silence the same way. The message is the reason only — never a
 * host, password or driver string.
 */
export const STATUTE_LIBRARY_UNAVAILABLE_REASONS = Object.freeze([
  "unreachable",
  "timeout",
  "auth",
  "tls",
  "permission",
  "schema_missing",
  "contract_missing",
  "stale",
  "wrong_role",
  "inconsistent",
  "circuit_open",
  "busy",
  "missing_config",
  "error",
] as const)
export type StatuteLibraryUnavailableReason = (typeof STATUTE_LIBRARY_UNAVAILABLE_REASONS)[number]

export class StatuteLibraryUnavailableError extends Error {
  readonly reason: StatuteLibraryUnavailableReason

  constructor(reason: StatuteLibraryUnavailableReason) {
    super(`statute_library_unavailable:${reason}`)
    this.name = "StatuteLibraryUnavailableError"
    this.reason = reason
  }
}
