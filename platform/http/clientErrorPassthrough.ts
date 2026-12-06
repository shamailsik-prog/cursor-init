/**
 * Client error codes that may cross the Next route and the Functions mirror.
 *
 * A code is forwarded only when it matches the allowlist spelling (lowercase
 * snake_case, bounded length). A sentence, an uppercase mask such as
 * REQUEST_FAILED, or an unknown 5xx stays off the wire. Validation keeps 400
 * and a field token in `reason`. A role refusal is 403 role_not_permitted.
 * The document vault is 503 vault_unconfigured. A workflow race loss is 409
 * workflow_conflict. Anything else on 5xx is a generic code plus a fixed
 * server log line that never includes the upstream message, a stack, a secret,
 * or an environment value.
 */

const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/
const SAFE_FIELD = /^[a-z][a-z0-9_]{0,40}$/

/** Masks the proxy used when it had no specific code. They are not forwarded over a known reason. */
const MASKS = new Set([
  "request_failed",
  "invalid_request",
  "internal",
  "forbidden",
  "conflict",
  "unspecified",
  "error",
])

export type MappedClientError = {
  status: number
  code: string
  error: string
  reason?: string
  /** Fixed log line. Never the upstream message. */
  logReason?: string
}

type Duck = {
  name?: string
  status?: number
  code?: string
  message?: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function isSafeClientCode(code: string): boolean {
  return SAFE_CODE.test(code)
}

function isSafeField(value: string): boolean {
  return SAFE_FIELD.test(value)
}

function readCode(body: unknown): string | undefined {
  if (!isObject(body)) return undefined
  if (typeof body.code === "string") return body.code
  if (typeof body.error === "string" && isSafeClientCode(body.error)) return body.error
  if (isObject(body.error) && typeof body.error.code === "string") return body.error.code
  return undefined
}

function readMessage(body: unknown): string | undefined {
  if (!isObject(body)) return undefined
  if (typeof body.error === "string") return body.error
  if (isObject(body.error) && typeof body.error.message === "string") return body.error.message
  if (typeof body.message === "string") return body.message
  return undefined
}

function readField(body: unknown): string | undefined {
  if (!isObject(body)) return undefined
  return typeof body.reason === "string" && isSafeField(body.reason) ? body.reason : undefined
}

function duckOf(err: unknown): Duck {
  if (!err || typeof err !== "object") return {}
  const record = err as { name?: unknown; status?: unknown; code?: unknown; message?: unknown }
  return {
    name: typeof record.name === "string" ? record.name : undefined,
    status: typeof record.status === "number" ? record.status : undefined,
    code: typeof record.code === "string" ? record.code : undefined,
    message: typeof record.message === "string" ? record.message : undefined,
  }
}

function roleRefusal(): MappedClientError {
  return { status: 403, code: "role_not_permitted", error: "role not permitted" }
}

function belowMatter(): MappedClientError {
  return {
    status: 400,
    code: "classification_below_matter",
    error: "document classification cannot be lower than matter classification",
    reason: "classification",
  }
}

function vault(message?: string): MappedClientError {
  return {
    status: 503,
    code: "vault_unconfigured",
    error: vaultClientText(message),
    logReason: "vault_unconfigured: document object store is not configured",
  }
}

/**
 * The route's own configuration sentence may reach the client. A parenthetical,
 * a `value:` tail, or a long hex run is a secret or a raw setting and is removed.
 * The log line stays the fixed reason and never carries this text.
 */
function vaultClientText(message: string | undefined): string {
  const fallback = "document vault is not configured"
  if (!message) return fallback
  const cleaned = message.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+value:\s+\S.*$/i, "").trim()
  if (
    cleaned.length > 0 &&
    cleaned.length <= 240 &&
    !/[\r\n]/.test(cleaned) &&
    isVaultText(cleaned) &&
    !/[0-9a-f]{32,}/i.test(cleaned)
  ) {
    return cleaned
  }
  return fallback
}

function workflowConflict(): MappedClientError {
  return { status: 409, code: "workflow_conflict", error: "workflow conflict" }
}

function isVaultText(message: string): boolean {
  // Configuration sentences only. A path-safety error that mentions a document
  // object is not one of these. The sentence may be returned; it is never logged.
  return /encryption[_ ]key|DOCUMENT_OBJECT_ROOT|DOCUMENT_OBJECT_BACKEND|document object store is not configured|document vault is not configured|S3-compatible document object/i.test(
    message
  )
}

function known(code: string | undefined, message: string | undefined): MappedClientError | undefined {
  if (code === "role_not_permitted" || message === "partner role required" || message === "approver is not a partner") {
    return roleRefusal()
  }
  if (
    code === "classification_below_matter" ||
    message === "document classification cannot be lower than matter classification"
  ) {
    return belowMatter()
  }
  if (code === "workflow_conflict" || message === "workflow conflict") return workflowConflict()
  if (code === "vault_unconfigured" || (message !== undefined && isVaultText(message))) return vault(message)
  return undefined
}

function generic5xx(status: number): MappedClientError {
  const http = status >= 500 && status <= 599 ? status : 503
  return { status: http, code: "request_failed", error: "request_failed", logReason: `${http} request_failed` }
}

export function mappedBody(mapped: MappedClientError): { error: string; code: string; reason?: string } {
  return { error: mapped.error, code: mapped.code, ...(mapped.reason ? { reason: mapped.reason } : {}) }
}

/** A fixed reason line. The upstream message is not included. */
export function logMappedReason(scope: string, mapped: MappedClientError): void {
  if (mapped.logReason) console.error(`[api] ${scope}: ${mapped.logReason}`)
}

/**
 * The Functions mirror's view of a Next core response. Specific allowlisted
 * codes keep their status. A known refusal is recovered from a generic mask.
 */
export function mapCoreResponse(body: unknown, status: number): MappedClientError {
  const code = readCode(body)
  const message = readMessage(body)
  const field = readField(body)
  const match = known(code, message)
  if (match) {
    const masked = code === undefined || !isSafeClientCode(code) || MASKS.has(code)
    if (!masked) return withoutLog(match)
    return match
  }
  if (code && isSafeClientCode(code) && !MASKS.has(code)) {
    const http = status >= 400 && status <= 599 ? status : 400
    return { status: http, code, error: code, ...(field ? { reason: field } : {}) }
  }
  if (status === 400) return { status: 400, code: "invalid_request", error: "invalid request", ...(field ? { reason: field } : {}) }
  if (status === 403) return { status: 403, code: "forbidden", error: "forbidden" }
  if (status === 404) return { status: 404, code: "not_found", error: "not found" }
  if (status === 409) return { status: 409, code: "conflict", error: "conflict" }
  if (status === 413) return { status: 413, code: "payload_too_large", error: "payload too large" }
  if (status >= 500) return generic5xx(status)
  const http = status >= 400 && status <= 599 ? status : 500
  return { status: http, code: "request_failed", error: "request_failed" }
}

function withoutLog(mapped: MappedClientError): MappedClientError {
  return {
    status: mapped.status,
    code: mapped.code,
    error: mapped.error,
    ...(mapped.reason ? { reason: mapped.reason } : {}),
  }
}

/**
 * A thrown refusal from a route or a service. `null` means this is not a
 * client refusal the proxy knows: the caller decides the generic answer.
 * Recognises a PublicError from another module copy by its fields, not only
 * by `instanceof`.
 */
export function mapThrown(err: unknown): MappedClientError | null {
  const duck = duckOf(err)
  if (duck.name === "DocumentObjectConfigurationError") return vault(duck.message)
  const match = known(duck.code, duck.message)
  if (match) return match
  if (duck.code && isSafeClientCode(duck.code) && !MASKS.has(duck.code) && typeof duck.status === "number") {
    const http = duck.status >= 400 && duck.status <= 599 ? duck.status : 400
    return { status: http, code: duck.code, error: duck.code }
  }
  return null
}

/** A PublicError-shaped refusal, including one constructed by another module copy. */
export function isNamedClientError(err: unknown): boolean {
  const duck = duckOf(err)
  return duck.name === "PublicError" || duck.name === "IdempotencyError" || duck.name === "CorpusUnavailableError"
}
