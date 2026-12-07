/**
 * A brand shared by this process's own client errors, including a second copy
 * of the same class loaded in this realm. An upstream error does not carry it.
 */
export const CLIENT_ERROR_BRAND = Symbol.for("sikander.clientError")

export function brandClientError(target: object): void {
  Object.defineProperty(target, CLIENT_ERROR_BRAND, { value: true })
}

export function isBrandedClientError(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  return (value as { [CLIENT_ERROR_BRAND]?: unknown })[CLIENT_ERROR_BRAND] === true
}
