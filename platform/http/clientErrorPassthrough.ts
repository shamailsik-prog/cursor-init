/**
 * Client error codes that may cross the Next route and the Functions mirror.
 *
 * A code is forwarded only when it matches the allowlist spelling (lowercase
 * snake_case, bounded length). A sentence, an uppercase mask such as
 * REQUEST_FAILED, or an unknown 5xx stays off the wire. Validation keeps 400
 * and an allowlisted field token in `reason`. A role refusal is 403
 * role_not_permitted. A workflow race loss is 409 workflow_conflict. A vault
 * failure is 503 vault_unconfigured, and the client sentence is chosen from
 * the vault code. The Error message is never copied. Anything else on 5xx is
 * a generic code plus a fixed server log line.
 */

import { isBrandedClientError } from "@/platform/http/clientErrorBrand"
import type { VaultConfigurationCode } from "@/platform/documents/documentObjectStoreTypes"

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

/** The only field tokens a client reason may carry. */
const REASON_ALLOWLIST = new Set(["classification"])

/**
 * One fixed sentence per vault code. Unknown codes, and any Error message,
 * use the generic sentence. Nothing here is read from the thrown text.
 */
export const VAULT_CLIENT_SENTENCES: Record<VaultConfigurationCode, string> = {
  vault_key_missing: "document vault encryption key is not configured",
  vault_key_malformed: "document vault encryption key is not valid",
  vault_root_missing: "document vault storage root is not configured",
  vault_backend_unsupported: "document vault storage backend is not configured",
  vault_s3_unconfigured: "document vault object storage is not configured",
  vault_s3_endpoint: "document vault object storage endpoint is not configured",
  vault_s3_bucket: "document vault object storage bucket is not configured",
  vault_s3_region: "document vault object storage region is not configured",
  vault_s3_setting: "document vault object storage setting is not valid",
}

export const VAULT_GENERIC_SENTENCE = "document vault is not configured"

const VAULT_SENTENCE_SET = new Set<string>([...Object.values(VAULT_CLIENT_SENTENCES), VAULT_GENERIC_SENTENCE])

export type MappedClientError = {
  status: number
  code: string
  error: string
  reason?: string
  /** Fixed log line. Never the upstream message. Never copied onto the response. */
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

export function isAllowlistedReason(value: string): boolean {
  return REASON_ALLOWLIST.has(value)
}

export function isAllowlistedVaultSentence(value: string): boolean {
  return VAULT_SENTENCE_SET.has(value)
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
  return typeof body.reason === "string" && isSafeField(body.reason) && isAllowlistedReason(body.reason) ? body.reason : undefined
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

/** A status outside 4xx/5xx is not a client status. It never stays 2xx. */
export function clampClientStatus(status: number): number {
  if (status >= 400 && status <= 599) return status
  return 500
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

function vaultSentence(selector: string | undefined, message: string | undefined): string {
  if (selector && Object.prototype.hasOwnProperty.call(VAULT_CLIENT_SENTENCES, selector)) {
    return VAULT_CLIENT_SENTENCES[selector as VaultConfigurationCode]
  }
  if (message && isAllowlistedVaultSentence(message)) return message
  return VAULT_GENERIC_SENTENCE
}

function vault(selector?: string, message?: string): MappedClientError {
  return {
    status: 503,
    code: "vault_unconfigured",
    error: vaultSentence(selector, message),
    logReason: "vault_unconfigured: document object store is not configured",
  }
}

function workflowConflict(): MappedClientError {
  return { status: 409, code: "workflow_conflict", error: "workflow conflict" }
}

function isVaultSelector(code: string | undefined): boolean {
  return code === "vault_unconfigured" || (code !== undefined && Object.prototype.hasOwnProperty.call(VAULT_CLIENT_SENTENCES, code))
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
  if (isVaultSelector(code)) return vault(code, message)
  return undefined
}

function generic5xx(status: number): MappedClientError {
  const http = status >= 500 && status <= 599 ? status : 503
  return { status: http, code: "request_failed", error: "request_failed", logReason: `${http} request_failed` }
}

function upstreamRefusal(): MappedClientError {
  return { status: 502, code: "request_failed", error: "request_failed", logReason: "502 request_failed" }
}

export function mappedBody(mapped: MappedClientError): { error: string; code: string; reason?: string } {
  const body: { error: string; code: string; reason?: string } = { error: mapped.error, code: mapped.code }
  if (mapped.reason && isAllowlistedReason(mapped.reason)) body.reason = mapped.reason
  return body
}

/** A fixed reason line. The upstream message is not included. */
export function logMappedReason(scope: string, mapped: MappedClientError): void {
  if (mapped.logReason) console.error(`[api] ${scope}: ${mapped.logReason}`)
}

/**
 * The Functions mirror's view of a Next core response. Specific allowlisted
 * codes keep their status, clamped to 4xx/5xx. A known refusal is recovered
 * from a generic mask. A vault sentence is used only when it is one of the
 * fixed sentences.
 */
export function mapCoreResponse(body: unknown, status: number): MappedClientError {
  const code = readCode(body)
  const message = readMessage(body)
  const field = readField(body)
  const match = known(code, message)
  if (match) {
    const mapped = { ...match, status: clampClientStatus(match.status) }
    // A vault failure always keeps its fixed log line. A specific code that
    // was already on the wire does not grow an extra log.
    if (mapped.code === "vault_unconfigured") return mapped
    const masked = code === undefined || !isSafeClientCode(code) || MASKS.has(code)
    if (!masked) return withoutLog(mapped)
    return mapped
  }
  if (code && isSafeClientCode(code) && !MASKS.has(code)) {
    return { status: clampClientStatus(status), code, error: code, ...(field ? { reason: field } : {}) }
  }
  if (status === 400) return { status: 400, code: "invalid_request", error: "invalid request", ...(field ? { reason: field } : {}) }
  if (status === 403) return { status: 403, code: "forbidden", error: "forbidden" }
  if (status === 404) return { status: 404, code: "not_found", error: "not found" }
  if (status === 409) return { status: 409, code: "conflict", error: "conflict" }
  if (status === 413) return { status: 413, code: "payload_too_large", error: "payload too large" }
  if (status >= 500 && status <= 599) return generic5xx(status)
  if (status >= 400 && status <= 599) return { status, code: "request_failed", error: "request_failed" }
  return { status: 500, code: "request_failed", error: "request_failed", logReason: "500 request_failed" }
}

function withoutLog(mapped: MappedClientError): MappedClientError {
  return {
    status: mapped.status,
    code: mapped.code,
    error: mapped.error,
    ...(mapped.reason ? { reason: mapped.reason } : {}),
  }
}

function vaultCodeOf(err: object): string | undefined {
  const code = (err as { vaultCode?: unknown }).vaultCode
  return typeof code === "string" ? code : undefined
}

/**
 * A thrown refusal from our own branded errors. `null` means the caller
 * decides the generic answer. An upstream error that already carries a status
 * or a code (for example 401 invalid_grant) is a generic 502. Its message is
 * not copied.
 */
export function mapThrown(err: unknown): MappedClientError | null {
  if (isBrandedClientError(err) && err !== null && typeof err === "object" && (err as { name?: unknown }).name === "DocumentObjectConfigurationError") {
    return vault(vaultCodeOf(err))
  }
  if (!isBrandedClientError(err)) {
    const duck = duckOf(err)
    if (typeof duck.status === "number" || (typeof duck.code === "string" && duck.code.length > 0)) return upstreamRefusal()
    return null
  }
  const duck = duckOf(err)
  const match = known(duck.code, duck.message)
  if (match) return { ...match, status: clampClientStatus(match.status) }
  if (duck.code && isSafeClientCode(duck.code) && !MASKS.has(duck.code) && typeof duck.status === "number") {
    return { status: clampClientStatus(duck.status), code: duck.code, error: duck.code }
  }
  return null
}

/** A PublicError-shaped refusal, including one constructed by another module copy. */
export function isNamedClientError(err: unknown): boolean {
  return isBrandedClientError(err)
}
