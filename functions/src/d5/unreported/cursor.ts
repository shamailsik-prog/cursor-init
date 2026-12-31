/**
 * AES-256-GCM search cursors for L3.5 unreported judgments.
 * Reuses SIKANDER_CITATION_CURSOR_KEY (same secret as citation cursors). No new secret infra.
 * The payload is the last scanned document id (which may be hidden). uid, firmId and the query
 * hash are bound as GCM authenticated data so a cursor from another caller or purpose is 400.
 */
import * as crypto from "node:crypto"
import { HttpError } from "../../http/errors"

export type UnreportedCursor = {
  a: string
}

const FALLBACK_DOMAIN = "sikander.unreported.cursor.v1"
const HKDF_INFO = "sikander/l35-unreported-cursor/v1"
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

function cursorFallbackAllowed(): boolean {
  if (process.env.FUNCTIONS_EMULATOR === "true") return true
  if (process.env.NODE_ENV === "test" || process.env.VITEST === "true") return true
  return false
}

function cursorIkm(): Buffer {
  const fromEnv = process.env.SIKANDER_CITATION_CURSOR_KEY
  const configured = typeof fromEnv === "string" && fromEnv.trim().length >= 16 ? fromEnv.trim() : null
  if (configured === null && !cursorFallbackAllowed()) throw new HttpError(503, "unreported_cursor_unconfigured")
  return configured === null
    ? crypto.createHash("sha256").update(FALLBACK_DOMAIN).digest()
    : Buffer.from(configured, "utf8")
}

function derivedKey(): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", cursorIkm(), Buffer.alloc(0), HKDF_INFO, KEY_BYTES))
}

function aadOf(expected: { uid: string; firmId: string; q: string }): Buffer {
  return Buffer.from(`${expected.uid}\n${expected.firmId}\n${expected.q}`, "utf8")
}

function b64url(bytes: Buffer): string {
  return bytes.toString("base64url")
}

function sameTag(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

function refused(): never {
  throw new HttpError(400, "invalid_cursor")
}

export function unreportedQueryHash(input: { q: string; matterId: string | null }): string {
  return crypto.createHash("sha256").update(`${input.q}\n${input.matterId ?? ""}`, "utf8").digest("base64url")
}

export function assertUnreportedCursorConfigured(): void {
  derivedKey()
}

export function sealUnreportedCursor(input: { uid: string; firmId: string; q: string; afterId: string }): string {
  if (input.afterId.length === 0) refused()
  const key = derivedKey()
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(aadOf({ uid: input.uid, firmId: input.firmId, q: input.q }))
  const plaintext = Buffer.from(JSON.stringify({ a: input.afterId }), "utf8")
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${b64url(iv)}.${b64url(ciphertext)}.${b64url(tag)}`
}

export function openUnreportedCursor(
  token: string,
  expected: { uid: string; firmId: string; q: string }
): UnreportedCursor {
  if (typeof token !== "string") refused()
  const parts = token.split(".")
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) refused()
  let iv: Buffer
  let ciphertext: Buffer
  let tag: Buffer
  try {
    iv = Buffer.from(parts[0], "base64url")
    ciphertext = Buffer.from(parts[1], "base64url")
    tag = Buffer.from(parts[2], "base64url")
  } catch {
    refused()
  }
  if (iv.length !== IV_BYTES || ciphertext.length === 0 || tag.length !== TAG_BYTES) refused()
  const tagCopy = Buffer.from(tag)
  if (!sameTag(tag, tagCopy)) refused()
  const decipher = crypto.createDecipheriv("aes-256-gcm", derivedKey(), iv)
  decipher.setAAD(aadOf(expected))
  decipher.setAuthTag(tag)
  let parsed: unknown
  try {
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
    parsed = JSON.parse(plain) as unknown
  } catch {
    refused()
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) refused()
  const afterId = (parsed as { a?: unknown }).a
  if (typeof afterId !== "string" || afterId.length === 0) refused()
  return { a: afterId }
}
