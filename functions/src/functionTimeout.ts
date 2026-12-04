/**
 * Pinned timeout for `api`. The idempotency lease
 * (http/idempotency.ts) must outlive it, or a slow but live request could be
 * taken over and run twice; that module asserts this when it loads.
 *
 * This module registers no Cloud Function. The route-table build check imports
 * it. Importing `health.ts` for the constant would also declare `health`.
 */
export const FUNCTION_TIMEOUT_SECONDS = 120
