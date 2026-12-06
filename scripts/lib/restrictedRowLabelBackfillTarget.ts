/**
 * Real-project gate for the restricted-row label stamp.
 * Emulator mode keeps the loopback guard. A real project must be the staging id
 * in infra/deploy-manifest.json, or the production id with --allow-production.
 * --apply on a real project also needs --confirm equal to that project id.
 * The rules deploy accepts a marker only when this module recorded a real-project
 * re-dry-run whose pending, skipped, and unlabeled counts are all 0, and the
 * live re-run still reports those zeros. The marker carries the commit, the
 * firestore.rules hash, the plan digest, the project id, an ISO timestamp, and a nonce.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  RESTRICTED_ROW_COLLECTIONS,
  type RestrictedLabelCollectionCounts,
} from "@/platform/persistence/restrictedRowLabelBackfill"
import { assessMarkerBinding, type MarkerBindingContext, type MarkerBindingFields } from "./deployMarkerBinding"
import { assertRestrictedLabelEmulator } from "./restrictedRowLabelBackfillAdmin"

export type RestrictedLabelProjects = {
  staging: readonly string[]
  production: readonly string[]
}

export type RestrictedLabelTarget =
  | { mode: "emulator" }
  | { mode: "project"; projectId: string; production: boolean }

export type RestrictedLabelMarker = MarkerBindingFields & {
  kind: "restricted-row-label-apply" | "restricted-row-label-verify"
  mode: "emulator" | "project"
  projectId: string
  pending: number
  written: number
  skipped: number
  /** Rows whose stored classification is missing or not a known label. */
  unlabeled: number
  batches: number
  byCollection: RestrictedLabelCollectionCounts
}

export type RestrictedLabelLivePlan = {
  pending: number
  skipped: number
  unlabeled: number
  planDigest: string
}

export type RestrictedLabelAssessContext = MarkerBindingContext & {
  projectId: string
  live?: RestrictedLabelLivePlan
}

export type RestrictedLabelMarkerDecision =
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
        | "skipped"
        | "unlabeled"
        | "shape"
        | "nonce"
        | "commit"
        | "rules"
        | "age"
        | "digest"
        | "live"
    }

const MARKER_KINDS = new Set(["restricted-row-label-apply", "restricted-row-label-verify"])

export function restrictedLabelFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  if (index < 0) return undefined
  const value = argv[index + 1]
  if (typeof value !== "string" || value.length === 0 || value.startsWith("--")) return undefined
  return value
}

function manifestPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../infra/deploy-manifest.json")
}

function readProjectId(environments: object, name: string): string {
  const entry = (environments as Record<string, unknown>)[name]
  if (!entry || typeof entry !== "object") throw new Error("deploy manifest project ids are unusable")
  const id = (entry as { gcpProjectId?: unknown }).gcpProjectId
  if (typeof id !== "string" || id.length === 0 || id !== id.trim()) {
    throw new Error("deploy manifest project ids are unusable")
  }
  return id
}

export function loadRestrictedLabelProjects(manifest?: unknown): RestrictedLabelProjects {
  const body = manifest ?? JSON.parse(readFileSync(manifestPath(), "utf8"))
  if (!body || typeof body !== "object") throw new Error("deploy manifest project ids are unusable")
  const environments = (body as { environments?: unknown }).environments
  if (!environments || typeof environments !== "object") throw new Error("deploy manifest project ids are unusable")
  const staging = readProjectId(environments, "staging")
  const production = readProjectId(environments, "production")
  if (staging === production) throw new Error("deploy manifest project ids are unusable")
  return { staging: [staging], production: [production] }
}

/**
 * Emulator host set: loopback guard, then emulator mode (a --project flag does not
 * select the real project). Host unset: --project must be the staging allowlist
 * or, with --allow-production, the production id.
 */
export function resolveRestrictedLabelTarget(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  projects?: RestrictedLabelProjects,
  scriptName = "backfill-restricted-row-labels"
): RestrictedLabelTarget {
  const known = projects ?? loadRestrictedLabelProjects()
  const host = env.FIRESTORE_EMULATOR_HOST
  if (typeof host === "string" && host.length > 0) {
    assertRestrictedLabelEmulator(env)
    return { mode: "emulator" }
  }
  const projectId = restrictedLabelFlag(argv, "--project")
  if (!projectId) {
    throw new Error(`${scriptName} requires --project when FIRESTORE_EMULATOR_HOST is unset`)
  }
  if (known.staging.includes(projectId)) return { mode: "project", projectId, production: false }
  if (known.production.includes(projectId)) {
    if (!argv.includes("--allow-production")) {
      throw new Error(`${scriptName} refuses a production project without --allow-production`)
    }
    return { mode: "project", projectId, production: true }
  }
  throw new Error(`${scriptName} refuses a project that is not on the staging allowlist`)
}

/** A production dry-run or apply writes nothing unless --confirm is exactly the project id. */
export function assertRestrictedLabelProductionConfirmed(
  argv: readonly string[],
  target: RestrictedLabelTarget,
  scriptName = "backfill-restricted-row-labels"
): void {
  if (target.mode !== "project" || !target.production) return
  const confirm = restrictedLabelFlag(argv, "--confirm")
  if (confirm !== target.projectId) {
    throw new Error(`${scriptName} refuses a production project unless --confirm equals the project id`)
  }
}

/** Real-project --apply writes nothing unless --confirm is exactly the project id. */
export function assertRestrictedLabelApplyConfirmed(
  argv: readonly string[],
  target: RestrictedLabelTarget,
  scriptName = "backfill-restricted-row-labels"
): void {
  if (!argv.includes("--apply")) return
  if (target.mode === "emulator") return
  const confirm = restrictedLabelFlag(argv, "--confirm")
  if (confirm !== target.projectId) {
    throw new Error(`${scriptName} refuses --apply unless --confirm equals the project id`)
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function isCollectionCounts(value: unknown): value is RestrictedLabelCollectionCounts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  for (const name of RESTRICTED_ROW_COLLECTIONS) {
    const row = record[name]
    if (!row || typeof row !== "object" || Array.isArray(row)) return false
    const counts = row as Record<string, unknown>
    if (!isCount(counts.change) || !isCount(counts.alreadyLabeled) || !isCount(counts.skipped)) return false
  }
  return true
}

function assessContext(projectIdOrContext: string | RestrictedLabelAssessContext): RestrictedLabelAssessContext {
  if (typeof projectIdOrContext === "string") {
    return { projectId: projectIdOrContext, commitSha: "", rulesSha256: "", nowMs: Date.now() }
  }
  return projectIdOrContext
}

/** Counts, binding, and project. Does not read Firestore. Ok here is not a rules authorisation. */
export function assessRestrictedLabelMarkerStatic(
  raw: string,
  projectIdOrContext: string | RestrictedLabelAssessContext
): RestrictedLabelMarkerDecision {
  return assessRestrictedLabelMarkerBody(raw, assessContext(projectIdOrContext), false)
}

/** Fail closed. An emulator marker never authorises a rules deploy. Authorisation requires the live plan. */
export function assessRestrictedLabelMarker(
  raw: string,
  projectIdOrContext: string | RestrictedLabelAssessContext
): RestrictedLabelMarkerDecision {
  return assessRestrictedLabelMarkerBody(raw, assessContext(projectIdOrContext), true)
}

function assessRestrictedLabelMarkerBody(
  raw: string,
  context: RestrictedLabelAssessContext,
  requireLive: boolean
): RestrictedLabelMarkerDecision {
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
  if (typeof marker.kind !== "string" || !MARKER_KINDS.has(marker.kind)) return { ok: false, reason: "kind" }
  if (marker.projectId !== projectId) return { ok: false, reason: "project" }
  if (marker.mode !== "project") return { ok: false, reason: "mode" }
  if (
    !isCount(marker.pending) ||
    !isCount(marker.written) ||
    !isCount(marker.skipped) ||
    !isCount(marker.unlabeled) ||
    !isCount(marker.batches)
  ) {
    return { ok: false, reason: "shape" }
  }
  if (!isCollectionCounts(marker.byCollection)) return { ok: false, reason: "shape" }
  if (marker.kind !== "restricted-row-label-verify") return { ok: false, reason: "kind" }
  if (marker.pending !== 0) return { ok: false, reason: "pending" }
  if (marker.skipped !== 0) return { ok: false, reason: "skipped" }
  if (marker.unlabeled !== 0) return { ok: false, reason: "unlabeled" }
  const binding = assessMarkerBinding(marker, context)
  if (!binding.ok) return binding
  if (!requireLive) return { ok: true }
  if (!context.live) return { ok: false, reason: "live" }
  if (context.live.pending !== 0 || context.live.skipped !== 0 || context.live.unlabeled !== 0) {
    return { ok: false, reason: "live" }
  }
  if (context.live.planDigest !== marker.planDigest) return { ok: false, reason: "digest" }
  return { ok: true }
}

export function writeRestrictedLabelMarker(file: string, marker: RestrictedLabelMarker): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(marker)}\n`, { encoding: "utf8" })
  renameSync(tmp, file)
}
