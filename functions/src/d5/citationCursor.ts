/**
 * Binds a citation page cursor to the query that produced it.
 * The inner cursor is the corpus reader's own token. The wrapper is HMAC-SHA256
 * over the kind, the query, the reporter and that inner token. A mismatch,
 * a wrong kind, or a broken mac is invalid_cursor.
 */
import { createHmac, createHash, timingSafeEqual } from "node:crypto"
import { HttpError } from "../http/errors"

export type CitationCursorKind = "search" | "landmarks"

type Sealed = {
  k: CitationCursorKind
  q: string
  r: string
  c: string
}

const DOMAIN = "sikander.citation-viewer.cursor.v1"

function cursorFallbackAllowed(): boolean {
  if (process.env.FUNCTIONS_EMULATOR === "true") return true
  if (typeof process.env.FIRESTORE_EMULATOR_HOST === "string" && process.env.FIRESTORE_EMULATOR_HOST !== "") return true
  if (process.env.NODE_ENV === "test" || process.env.VITEST === "true") return true
  return false
}

function cursorKey(): Buffer {
  const fromEnv = process.env.SIKANDER_CITATION_CURSOR_KEY
  const configured = typeof fromEnv === "string" && fromEnv.trim().length >= 16 ? fromEnv.trim() : null
  if (configured === null && !cursorFallbackAllowed()) throw new HttpError(503, "citation_cursor_unconfigured")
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

export function sealCitationCursor(input: { kind: CitationCursorKind; q: string; reporter: string; inner: string }): string {
  const body = b64url(Buffer.from(JSON.stringify({ k: input.kind, q: input.q, r: input.reporter, c: input.inner }), "utf8"))
  return `${body}.${mac(body)}`
}

export function openCitationCursor(
  token: string,
  expected: { kind: CitationCursorKind; q: string; reporter: string }
): string | null {
  const refused = (): never => {
    throw new HttpError(400, "invalid_cursor")
  }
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
  const row = parsed as Partial<Sealed>
  if (row.k !== expected.kind) refused()
  if (row.q !== expected.q || row.r !== expected.reporter) return null
  const inner = typeof row.c === "string" ? row.c : ""
  if (inner.length === 0) refused()
  return inner
}
