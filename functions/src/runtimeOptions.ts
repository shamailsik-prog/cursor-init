import { gcpProjectIdForDeployProfile } from "./deployManifestProfile"
import { NON_PROD_LIKE_PROFILES } from "./deployRuntimeProfile"

/**
 * F32: explicit Cloud Functions v2 runtime defaults (manifest parity).
 *
 * firebase-tools 15.36 and 15.38 copy `endpoint.serviceAccount` into Cloud
 * Scheduler `oidcToken.serviceAccountEmail` without expanding a trailing `@`
 * (`jobFromEndpoint`). The Cloud Functions resource path still calls
 * `formatServiceAccount`. A bare `sikander-functions@` therefore makes every
 * scheduled upsert return HTTP 400. The full email is read when a trigger
 * declares its options (`serviceAccount` is a getter). Importing this module
 * does not resolve it, so the route-table build check can load without a
 * project. A known profile that disagrees with GCLOUD_PROJECT,
 * GOOGLE_CLOUD_PROJECT or FIREBASE_CONFIG.projectId throws when the getter
 * runs. So does an unknown profile, or no project at all. There is no
 * `{{ params.PROJECT_ID }}` fallback.
 */

export const REGION = "asia-south1" as const
export const RUNTIME_SERVICE_ACCOUNT_ID = "sikander-functions" as const
/** Identity local-part plus `@`. Not a Cloud Scheduler serviceAccountEmail. */
export const RUNTIME_SERVICE_ACCOUNT = `${RUNTIME_SERVICE_ACCOUNT_ID}@` as const

const BARE_SERVICE_ACCOUNT_SHORTHAND = /^[A-Za-z][A-Za-z0-9-]*@$/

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

function firebaseConfigProjectId(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined
  try {
    const parsed = JSON.parse(raw) as { projectId?: unknown }
    if (typeof parsed.projectId === "string" && parsed.projectId.trim()) return parsed.projectId.trim()
  } catch {
    return undefined
  }
  return undefined
}

/** Project ids the CLI or emulator injected, in resolution order. */
export function observedDeployProjectIds(env: Record<string, string | undefined>): string[] {
  const ids: string[] = []
  const gcloud = env.GCLOUD_PROJECT?.trim()
  if (gcloud) ids.push(gcloud)
  const google = env.GOOGLE_CLOUD_PROJECT?.trim()
  if (google) ids.push(google)
  const firebase = firebaseConfigProjectId(env.FIREBASE_CONFIG)
  if (firebase) ids.push(firebase)
  return ids
}

/**
 * Project the runtime service account is baked for.
 * A known manifest profile must agree with every injected project id.
 * An unknown profile is a typo and throws. No project at all throws.
 */
export function deployProjectIdFromEnv(env: Record<string, string | undefined>): string {
  const profile = env.SIKANDER_DEPLOY_PROFILE?.trim()
  const mapped = profile ? gcpProjectIdForDeployProfile(profile) : undefined
  if (profile && !mapped && !NON_PROD_LIKE_PROFILES.has(profile)) {
    throw new Error(`unknown deploy profile: ${profile}`)
  }
  const observed = observedDeployProjectIds(env)
  if (mapped) {
    const conflict = observed.find((id) => id !== mapped)
    if (conflict) {
      throw new Error(
        `SIKANDER_DEPLOY_PROFILE ${profile} maps to ${mapped} which conflicts with process project ${conflict}`,
      )
    }
    return mapped
  }
  const projectId = observed[0]
  if (!projectId) throw new Error("deploy project id is missing")
  return projectId
}

export function runtimeServiceAccountEmail(env: Record<string, string | undefined> = process.env): string {
  return runtimeServiceAccountEmailForProject(deployProjectIdFromEnv(env))
}

export const RUNTIME_DEFAULTS = {
  region: REGION,
  get serviceAccount(): string {
    return runtimeServiceAccountEmail()
  },
  memory: "256MiB" as const,
  concurrency: 1,
  minInstances: 0,
}

export const INTERNAL_ONLY = "ALLOW_INTERNAL_ONLY" as const
