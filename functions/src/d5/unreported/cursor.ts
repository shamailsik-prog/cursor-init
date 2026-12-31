/**
 * HMAC-SHA256 search cursors for L3.5 unreported judgments.
 * Reuses SIKANDER_CITATION_CURSOR_KEY (same secret as citation cursors). No new secret infra.
 * The payload is bound to the caller's uid, firm, and query hash. `afterId` is only ever a row
 * the caller could read when the cursor was issued.
 */
import { createHmac, createHash, timingSafeEqual } from "node:crypto"
import { HttpError } from "../../http/errors"

export type UnreportedCursorKind = "s" | "r"

export type UnreportedCursor = {
  k: UnreportedCursorKind
  u: string
  f: string
  q: string
  a: string
}

const DOMAIN = "sikander.unreported.cursor.v1"

function cursorFallbackAllowed(): boolean {
  if (process.env.FUNCTIONS_EMULATOR === "true") return true
  if (typeof process.env.FIRESTORE_EMULATOR_HOST === "string" && process.env.FIRESTORE_EMULATOR_HOST !== "") return true
  if (process.env.NODE_ENV === "test" || process.env.VITEST === "true") return true
  return false
}

function cursorKey(): Buffer {
  const fromEnv = process.env.SIKANDER_CITATION_CURSOR_KEY
  const configured = typeof fromEnv === "string" && fromEnv.trim().length >= 16 ? fromEnv.trim() : null
  if (configured === null && !cursorFallbackAllowed()) throw new HttpError(503, "unreported_cursor_unconfigured")
  return createHash("sha256").update(configured ?? DOMAIN).digest()
}

function b64url(bytes: Buffer): string {
  return bytes.toString("base64url")
}

function mac(body: string): string {
  return b64url(createHmac("sha256", cursorKey()).update(body).digest())
}

function same(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function refused(): never {
  throw new HttpError(400, "invalid_cursor")
}

export function unreportedQueryHash(input: { q: string; matterId: string | null }): string {
  return createHash("sha256").update(`${input.q}\n${input.matterId ?? ""}`, "utf8").digest("base64url")
}

export function sealUnreportedCursor(input: {
  kind: UnreportedCursorKind
  uid: string
  firmId: string
  q: string
  afterId: string
}): string {
  if (input.afterId.length === 0) refused()
  const body = b64url(
    Buffer.from(JSON.stringify({ k: input.kind, u: input.uid, f: input.firmId, q: input.q, a: input.afterId }), "utf8")
  )
  return `${body}.${mac(body)}`
}

export function openUnreportedCursor(
  token: string,
  expected: { uid: string; firmId: string; q: string }
): UnreportedCursor {
  if (typeof token !== "string") refused()
  const dot = token.indexOf(".")
  if (dot <= 0 || dot !== token.lastIndexOf(".")) refused()
  const body = token.slice(0, dot)
  const signature = token.slice(dot + 1)
  if (!same(signature, mac(body))) refused()
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown
  } catch {
    refused()
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) refused()
  const row = parsed as Partial<UnreportedCursor>
  if (row.k !== "s" && row.k !== "r") refused()
  if (row.u !== expected.uid || row.f !== expected.firmId || row.q !== expected.q) refused()
  if (typeof row.a !== "string" || row.a.length === 0) refused()
  return { k: row.k, u: row.u, f: row.f, q: row.q, a: row.a }
}
