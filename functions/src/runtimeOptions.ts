import { gcpProjectIdForDeployProfile } from "./deployManifestProfile"

/**
 * F32: explicit Cloud Functions v2 runtime defaults (manifest parity).
 *
 * firebase-tools 15.36 and 15.38 copy `endpoint.serviceAccount` into Cloud
 * Scheduler `oidcToken.serviceAccountEmail` without expanding a trailing `@`
 * (`jobFromEndpoint`). The Cloud Functions resource path still calls
 * `formatServiceAccount`. A bare `sikander-functions@` therefore makes every
 * scheduled upsert return HTTP 400. The value below is the full email for the
 * deploy project, resolved when this module loads.
 */

export const REGION = "asia-south1" as const
export const RUNTIME_SERVICE_ACCOUNT_ID = "sikander-functions" as const
/** Identity local-part plus `@`. Not a Cloud Scheduler serviceAccountEmail. */
export const RUNTIME_SERVICE_ACCOUNT = `${RUNTIME_SERVICE_ACCOUNT_ID}@` as const

const BARE_SERVICE_ACCOUNT_SHORTHAND = /^[A-Za-z][A-Za-z0-9-]*@$/
/**
 * firebase-tools resolves `{{ params.PROJECT_ID }}` while building the backend.
 * Used only when this module is imported with no project in the environment
 * (unit tests). Deploy and the Functions emulator always set GCLOUD_PROJECT.
 */
const UNRESOLVED_PROJECT_EMAIL = `${RUNTIME_SERVICE_ACCOUNT_ID}@{{ params.PROJECT_ID }}.iam.gserviceaccount.com`

export function isBareServiceAccountShorthand(value: string): boolean {
  return BARE_SERVICE_ACCOUNT_SHORTHAND.test(value)
}

export function runtimeServiceAccountEmailForProject(projectId: string): string {
  const id = projectId.trim()
  if (!id || id.includes("@") || /\s/.test(id)) {
    throw new Error("deploy project id is missing or invalid")
  }
  const email = `${RUNTIME_SERVICE_ACCOUNT_ID}@${id}.iam.gserviceaccount.com`
  if (isBareServiceAccountShorthand(email)) {
    throw new Error("runtime service account resolved to a bare shorthand")
  }
  return email
}

/** Manifest profile, then the project the CLI or emulator injected. */
export function deployProjectIdFromEnv(env: Record<string, string | undefined>): string | undefined {
  const profile = env.SIKANDER_DEPLOY_PROFILE?.trim()
  if (profile) {
    const fromProfile = gcpProjectIdForDeployProfile(profile)
    if (fromProfile) return fromProfile
  }
  const gcloud = env.GCLOUD_PROJECT?.trim()
  if (gcloud) return gcloud
  const google = env.GOOGLE_CLOUD_PROJECT?.trim()
  if (google) return google
  const raw = env.FIREBASE_CONFIG
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { projectId?: unknown }
    if (typeof parsed.projectId === "string" && parsed.projectId.trim()) return parsed.projectId.trim()
  } catch {
    return undefined
  }
  return undefined
}

export function runtimeServiceAccountEmail(env: Record<string, string | undefined> = process.env): string {
  const projectId = deployProjectIdFromEnv(env)
  if (!projectId) return UNRESOLVED_PROJECT_EMAIL
  return runtimeServiceAccountEmailForProject(projectId)
}

export const RUNTIME_DEFAULTS = {
  region: REGION,
  serviceAccount: runtimeServiceAccountEmail(),
  memory: "256MiB" as const,
  concurrency: 1,
  minInstances: 0,
}

export const INTERNAL_ONLY = "ALLOW_INTERNAL_ONLY" as const
