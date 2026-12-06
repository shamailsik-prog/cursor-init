/**
 * A deliberate rejection whose message is safe to show the client
 * ("unknown actor", "permission denied: not-member"). Only PublicError messages
 * are passed through by `publicErrorMessage`; every other error is logged
 * server-side and replaced by a generic fallback. Kept free of Next.js imports
 * so services/ and platform/ modules can throw it.
 */
import { brandClientError } from "@/platform/http/clientErrorBrand"

export class PublicError extends Error {
  readonly code?: string
  readonly status?: number
  constructor(message: string, code?: string, status?: number) {
    super(message)
    this.name = "PublicError"
    this.code = code
    this.status = status
    brandClientError(this)
  }
}
