import { onRequest } from "firebase-functions/v2/https"
import { INGRESS_SETTINGS } from "../deployConfig"
import { FUNCTION_TIMEOUT_SECONDS } from "../functionTimeout"
import { RUNTIME_DEFAULTS } from "../runtimeOptions"
import { createRouter } from "./routerRuntime"
import { ROUTES } from "./routes"

/**
 * The HTTP entry `api` (L18 §4.1): GET/POST/PUT under /api/{domain}/{service}/{function},
 * with `Authorization: Bearer <ID token>` and `X-Firm-Id`. It is the only entry point to
 * the P5 operations (U-1: there are no onCall callables); the firm comes from X-Firm-Id,
 * never the body, and every POST needs an Idempotency-Key.
 *
 * Per request: CORS (OPTIONS preflight ends here; an allowlisted Origin is echoed,
 * Vary: Origin, no cookies) → route (404 route_not_found / 405 method_not_allowed) → body
 * checks for POST/PUT (413 payload_too_large over 1 MB, 415
 * unsupported_media_type unless JSON, 400 invalid_body unless an object) →
 * auth (401/403; a failure is audited as a deny unless the client IP is over
 * its per-minute limit, then 429) → per-user rate limit (429 + Retry-After) →
 * idempotency for POST/PUT (400 / 409 / 422, each audited as a deny; a replay
 * is not audited, nor is 409 idempotency_effect_committed, the stored answer of
 * an operation whose effect committed: audit F09; a replay refused because its
 * matter was deleted, 403 matter_deleted or 409 idempotency_replay_unavailable,
 * is audited as a deny: audit F42 R21) → handler.
 *
 * Responses: 2xx → the operation's JSON result; errors → `{ error: { code } }`.
 * A CommittedEffectError (a Next core wrote, then returned 4xx) also sends
 * `Idempotency-Effect-Committed` and `effectCommitted` (FA-F02-001).
 * GET data is the parsed query (string values only; 400 invalid_query otherwise); list GETs
 * paginate with d1/pagination.ts (§4.3).
 *
 * `createRouter` lives in `routerRuntime.ts` (no P1 ops import) so the F02 boundary can mount
 * only F02_NEXT_AUTHORITY_ROUTES without loading committeeBrain (FA-F18-014).
 * The route table lives in `routes.ts` so `functions/build.mjs` can load it without
 * declaring a function or resolving the runtime service account.
 */

export type { Method, Route } from "./routerRuntime"
export { MAX_BODY_BYTES, buildRouteTable, createRouter } from "./routerRuntime"
export { ROUTES } from "./routes"

/** Built at module load, so a duplicate route fails the deploy bundle's first import. */
const router = createRouter(ROUTES)

export const api = onRequest(
  {
    ...RUNTIME_DEFAULTS,
    // The Functions emulator sets FIREBASE_DEBUG_FEATURES.enableCors. firebase-functions
    // then reflects every Origin unless this is exactly false. Production does not.
    // The router applies SIKANDER_CONSOLE_ALLOWED_ORIGINS itself.
    cors: false,
    maxInstances: 20,
    timeoutSeconds: FUNCTION_TIMEOUT_SECONDS,
    ingressSettings: INGRESS_SETTINGS,
  },
  router
)
