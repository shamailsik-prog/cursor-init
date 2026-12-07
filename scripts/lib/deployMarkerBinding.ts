/**
 * Bind a deploy marker to the tree that produced it.
 * A rules deploy accepts the marker only when the commit, the firestore.rules
 * hash, the age, and a live re-run of the plan all agree.
 */
import { createHash, randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

/** Thirty minutes. Not thirty days. */
export const MARKER_MAX_AGE_MS_MINUTES = 30
export const MARKER_MAX_AGE_MS = MARKER_MAX_AGE_MS_MINUTES * 60 * 1000

/** The Admin SDK reads this file. Other env vars do not count as a credential. */
export const REAL_CREDENTIAL_ENV_NAMES = ["GOOGLE_APPLICATION_CREDENTIALS"] as const

export type MarkerBindingFields = {
  commitSha: string
  rulesSha256: string
  planDigest: string
  recordedAt: string
  nonce: string
}

export type MarkerBindingContext = {
  commitSha: string
  rulesSha256: string
  nowMs: number
  maxAgeMs?: number
}

export function markerNonce(): string {
  return randomBytes(16).toString("hex")
}

export function gitCommitSha(cwd = process.cwd()): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim()
}

/** Non-empty `git status --porcelain` means HEAD does not describe the files being bound. */
export function worktreePorcelain(cwd = process.cwd()): string {
  return execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" })
}

export function assertCleanWorktree(cwd = process.cwd()): void {
  if (worktreePorcelain(cwd).trim() !== "") {
    throw new Error("refuses to bind a commit on a dirty worktree")
  }
}

export function firestoreRulesSha256(root = process.cwd()): string {
  return createHash("sha256").update(readFileSync(resolve(root, "firestore.rules"))).digest("hex")
}

export function sha256Json(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function currentMarkerBinding(planDigest: string, now = new Date()): MarkerBindingFields {
  return {
    commitSha: gitCommitSha(),
    rulesSha256: firestoreRulesSha256(),
    planDigest,
    recordedAt: now.toISOString(),
    nonce: markerNonce(),
  }
}

export function currentMarkerContext(nowMs = Date.now()): MarkerBindingContext {
  return { commitSha: gitCommitSha(), rulesSha256: firestoreRulesSha256(), nowMs }
}

/** Milliseconds since a UTC ISO timestamp, or undefined when the text is not one. */
export function markerAgeMs(recordedAt: string, nowMs: number): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(recordedAt)) return undefined
  const parsed = Date.parse(recordedAt)
  if (!Number.isFinite(parsed)) return undefined
  return nowMs - parsed
}

export function assessMarkerBinding(
  marker: Record<string, unknown>,
  context: MarkerBindingContext
): { ok: true } | { ok: false; reason: "shape" | "nonce" | "commit" | "rules" | "age" } {
  if (typeof marker.planDigest !== "string" || !/^[0-9a-f]{64}$/.test(marker.planDigest)) {
    return { ok: false, reason: "shape" }
  }
  if (typeof marker.nonce !== "string") return { ok: false, reason: "shape" }
  if (!/^[0-9a-f]{32}$/.test(marker.nonce)) return { ok: false, reason: "nonce" }
  if (typeof marker.commitSha !== "string") return { ok: false, reason: "shape" }
  if (!/^[0-9a-f]{40}$/.test(marker.commitSha) || marker.commitSha !== context.commitSha) {
    return { ok: false, reason: "commit" }
  }
  if (typeof marker.rulesSha256 !== "string") return { ok: false, reason: "shape" }
  if (!/^[0-9a-f]{64}$/.test(marker.rulesSha256) || marker.rulesSha256 !== context.rulesSha256) {
    return { ok: false, reason: "rules" }
  }
  if (typeof marker.recordedAt !== "string") return { ok: false, reason: "shape" }
  const age = markerAgeMs(marker.recordedAt, context.nowMs)
  const maxAge = context.maxAgeMs ?? MARKER_MAX_AGE_MS
  if (age === undefined || age < 0 || age > maxAge) return { ok: false, reason: "age" }
  return { ok: true }
}
