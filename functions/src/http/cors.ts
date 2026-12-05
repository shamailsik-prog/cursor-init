import type { Response } from "express"
import { isDeployedRuntime } from "../deployConfig"
import { header, type Headers } from "./headers"

/**
 * Browser console allowlist for the HTTP `api`.
 *
 * The console calls this function on another origin with Authorization, so the
 * browser sends a preflight. Origins are exact strings from
 * SIKANDER_CONSOLE_ALLOWED_ORIGINS. There is no wildcard and the request's
 * Origin is never copied through unless it is one of those strings.
 * A deployed runtime with the variable unset allows no cross-origin browser.
 * The emulator and any other non-deployed process, when the variable is unset,
 * allow loopback origins only. The console sends a bearer token, not cookies.
 */
export const CONSOLE_CORS_ALLOW_METHODS = "GET, POST, PUT"
export const CONSOLE_CORS_ALLOW_HEADERS = "Authorization, Content-Type, X-Firm-Id, Idempotency-Key"

const PREFLIGHT_METHODS = new Set(["GET", "POST", "PUT"])

type Env = Record<string, string | undefined>

function exactOrigin(value: string): string | null {
  if (!value || value.includes("*") || /[\s\r\n]/.test(value)) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.origin !== value) return null
  if (url.username || url.password) return null
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  return url.origin
}

function configuredOrigins(env: Env): ReadonlySet<string> | null {
  const raw = env.SIKANDER_CONSOLE_ALLOWED_ORIGINS
  if (raw === undefined || raw.trim() === "") return null
  const origins = new Set<string>()
  for (const part of raw.split(",")) {
    const origin = exactOrigin(part.trim())
    if (origin) origins.add(origin)
  }
  return origins
}

function isLoopbackOrigin(origin: string): boolean {
  const url = new URL(origin)
  // Node's URL.hostname keeps the brackets on an IPv6 address (`[::1]`).
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1"
}

function originAllowed(origin: string | null | undefined, env: Env): origin is string {
  if (!origin) return false
  const configured = configuredOrigins(env)
  if (configured) return configured.has(origin)
  if (isDeployedRuntime(env)) return false
  return isLoopbackOrigin(origin)
}

/**
 * Sets Vary: Origin and, for an allowlisted origin, Access-Control-Allow-Origin.
 * OPTIONS is answered here and does not reach auth. Returns true when the
 * response is finished.
 */
export function handleConsoleCors(
  req: { method?: string; headers: Headers },
  res: Response,
  env: Env = process.env
): boolean {
  const origin = exactOrigin(header(req.headers, "origin") ?? "")
  const method = (req.method ?? "").toUpperCase()
  const preflight = method === "OPTIONS"
  const requested = header(req.headers, "access-control-request-method")?.trim().toUpperCase()
  const methodAllowed = !preflight || (requested !== undefined && PREFLIGHT_METHODS.has(requested))
  const allowed = methodAllowed && originAllowed(origin, env)

  res.set("Vary", "Origin")
  if (allowed && origin) res.set("Access-Control-Allow-Origin", origin)
  if (!preflight) return false

  if (allowed) {
    res.set("Access-Control-Allow-Methods", CONSOLE_CORS_ALLOW_METHODS)
    res.set("Access-Control-Allow-Headers", CONSOLE_CORS_ALLOW_HEADERS)
    res.status(204)
  } else {
    res.status(403)
  }
  res.end()
  return true
}
