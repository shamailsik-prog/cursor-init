/**
 * The rules deploy accepts this marker only for a real-project re-dry-run
 * whose pending and blocked counts are both 0.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export type ConvertCopyMarker = {
  kind: "convert-copy-apply" | "convert-copy-verify"
  mode: "emulator" | "project"
  projectId: string
  pending: number
  written: number
  blocked: number
  left: number
  batches: number
}

export type ConvertCopyMarkerDecision =
  | { ok: true }
  | { ok: false; reason: "missing" | "parse" | "kind" | "project" | "mode" | "pending" | "blocked" | "shape" }

const KINDS = new Set(["convert-copy-apply", "convert-copy-verify"])

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

export function assessConvertCopyMarker(raw: string, projectId: string): ConvertCopyMarkerDecision {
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
  return { ok: true }
}

export function writeConvertCopyMarker(file: string, marker: ConvertCopyMarker): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(marker)}\n`, { encoding: "utf8" })
  renameSync(tmp, file)
}
