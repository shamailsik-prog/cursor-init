/**
 * The rules deploy accepts this marker only for a real-project re-dry-run
 * whose pending, blocked, and left counts are all 0, and whose commit,
 * rules hash, digest, and age still match. A left count above 0 does not authorise.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { assessMarkerBinding, type MarkerBindingContext, type MarkerBindingFields } from "./deployMarkerBinding"

export type ConvertCopyMarker = MarkerBindingFields & {
  kind: "convert-copy-apply" | "convert-copy-verify"
  mode: "emulator" | "project"
  projectId: string
  pending: number
  written: number
  blocked: number
  left: number
  batches: number
}

export type ConvertCopyLivePlan = {
  pending: number
  blocked: number
  left: number
  planDigest: string
}

export type ConvertCopyAssessContext = MarkerBindingContext & {
  projectId: string
  live?: ConvertCopyLivePlan
}

export type ConvertCopyMarkerDecision =
  | { ok: true }
  | {
      ok: false
      reason:
        | "missing"
        | "parse"
        | "kind"
        | "project"
        | "mode"
        | "pending"
        | "blocked"
        | "left"
        | "shape"
        | "nonce"
        | "commit"
        | "rules"
        | "age"
        | "digest"
        | "live"
    }

const KINDS = new Set(["convert-copy-apply", "convert-copy-verify"])

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function assessContext(projectIdOrContext: string | ConvertCopyAssessContext): ConvertCopyAssessContext {
  if (typeof projectIdOrContext === "string") {
    return { projectId: projectIdOrContext, commitSha: "", rulesSha256: "", nowMs: Date.now() }
  }
  return projectIdOrContext
}

export function assessConvertCopyMarkerStatic(
  raw: string,
  projectIdOrContext: string | ConvertCopyAssessContext
): ConvertCopyMarkerDecision {
  return assessConvertCopyMarkerBody(raw, assessContext(projectIdOrContext), false)
}

export function assessConvertCopyMarker(
  raw: string,
  projectIdOrContext: string | ConvertCopyAssessContext
): ConvertCopyMarkerDecision {
  return assessConvertCopyMarkerBody(raw, assessContext(projectIdOrContext), true)
}

function assessConvertCopyMarkerBody(
  raw: string,
  context: ConvertCopyAssessContext,
  requireLive: boolean
): ConvertCopyMarkerDecision {
  const projectId = context.projectId
  if (typeof projectId !== "string" || projectId.length === 0) return { ok: false, reason: "project" }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: "parse" }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "shape" }
  const marker = parsed as Record<string, unknown>
  if (typeof marker.kind !== "string" || !KINDS.has(marker.kind)) return { ok: false, reason: "kind" }
  if (marker.projectId !== projectId) return { ok: false, reason: "project" }
  if (marker.mode !== "project") return { ok: false, reason: "mode" }
  if (!isCount(marker.pending) || !isCount(marker.written) || !isCount(marker.blocked) || !isCount(marker.left) || !isCount(marker.batches)) {
    return { ok: false, reason: "shape" }
  }
  if (marker.kind !== "convert-copy-verify") return { ok: false, reason: "kind" }
  if (marker.pending !== 0) return { ok: false, reason: "pending" }
  if (marker.blocked !== 0) return { ok: false, reason: "blocked" }
  if (marker.left !== 0) return { ok: false, reason: "left" }
  const binding = assessMarkerBinding(marker, context)
  if (!binding.ok) return binding
  if (!requireLive) return { ok: true }
  if (!context.live) return { ok: false, reason: "live" }
  if (context.live.pending !== 0 || context.live.blocked !== 0) return { ok: false, reason: "live" }
  if (context.live.left !== 0) return { ok: false, reason: "left" }
  if (context.live.planDigest !== marker.planDigest) return { ok: false, reason: "digest" }
  return { ok: true }
}

export function writeConvertCopyMarker(file: string, marker: ConvertCopyMarker): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(marker)}\n`, { encoding: "utf8" })
  renameSync(tmp, file)
}
