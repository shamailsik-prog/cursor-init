import { onRequest } from "firebase-functions/v2/https"
import type { Request } from "firebase-functions/v2/https"
import type { Response } from "express"
import { GoogleAuth } from "google-auth-library"
import { deployContractViolations, INGRESS_SETTINGS, isDeployedRuntime, type Ingress } from "./deployConfig"
import { gcpProjectIdForDeployProfile } from "./deployManifestProfile"
import { dependencyReport, type DependencyKey, type DependencyVerdict } from "./healthDependencies"
import { REGION, RUNTIME_DEFAULTS, runtimeServiceAccountEmailForProject } from "./runtimeOptions"

export type { DependencyKey, DependencyVerdict } from "./healthDependencies"

export { REGION } from "./runtimeOptions"
export { FUNCTION_TIMEOUT_SECONDS } from "./functionTimeout"

export type Verdict = "ok" | "violated" | "unknown"

export type ContractKey = "region" | "database_location" | "ingress" | "proxy_trust" | "required_env" | "runtime_identity"

const METADATA_URL = "http://metadata.google.internal/computeMetadata/v1/instance/"
const METADATA_TTL_MS = 300_000
const METADATA_TIMEOUT_MS = 500
const DEPLOYED_API_INGRESS: Ingress = "ALLOW_INTERNAL_AND_GCLB"
/**
 * Cloud Run / Functions gen2 `instance/region` is
 * `projects/<project-number>/regions/<region-id>`. The region id is the single
 * segment after `/regions/`. Anything else is not parsed into a region.
 */
const INSTANCE_REGION_RESOURCE = /^projects\/[0-9]+\/regions\/([^/]+)$/

function regionVerdictFromMetadata(raw: string | undefined): Verdict {
  if (!raw) return "unknown"
  const resource = INSTANCE_REGION_RESOURCE.exec(raw)
  if (resource) return resource[1] === REGION ? "ok" : "violated"
  // A bare region id is still compared exactly. A slash-bearing value that is
  // not the resource name above is malformed and fails closed.
  if (raw.includes("/")) return "violated"
  return raw === REGION ? "ok" : "violated"
}

function deployedGcpProjectId(env: Record<string, string | undefined>): string | undefined {
  const gcloud = env.GCLOUD_PROJECT?.trim()
  if (gcloud) return gcloud
  const google = env.GOOGLE_CLOUD_PROJECT?.trim()
  if (google) return google
  return undefined
}

function expectedGcpProjectId(env: Record<string, string | undefined>, deployed: boolean): string | undefined {
  const profile = env.SIKANDER_DEPLOY_PROFILE?.trim()
  if (deployed) {
    if (!profile) return undefined
    return gcpProjectIdForDeployProfile(profile)
  }
  const fromProfile = gcpProjectIdForDeployProfile(profile)
  if (fromProfile) return fromProfile
  return deployedGcpProjectId(env)
}

function expectedRuntimeServiceAccountEmail(
  env: Record<string, string | undefined>,
  deployed: boolean,
): string | undefined {
  const projectId = expectedGcpProjectId(env, deployed)
  if (!projectId) return undefined
  return runtimeServiceAccountEmailForProject(projectId)
}

function runtimeProjectMatchesDeployProfile(env: Record<string, string | undefined>): Verdict {
  const profile = env.SIKANDER_DEPLOY_PROFILE?.trim()
  if (!profile) return "unknown"
  const bound = gcpProjectIdForDeployProfile(profile)
  const runtime = deployedGcpProjectId(env)
  if (!bound) return "violated"
  if (!runtime) return "unknown"
  return runtime === bound ? "ok" : "violated"
}

type Metadata = { region?: string; serviceAccount?: string }

let metadataCache: { at: number; value: Metadata | null } | null = null

async function defaultMetadataProbe(): Promise<Metadata> {
  const headers = { "Metadata-Flavor": "Google" }
  const read = async (path: string): Promise<string | undefined> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), METADATA_TIMEOUT_MS)
    try {
      const res = await fetch(`${METADATA_URL}${path}`, { headers, signal: controller.signal })
      if (!res.ok) return undefined
      return (await res.text()).trim() || undefined
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }
  const [region, serviceAccount] = await Promise.all([
    read("region"),
    read("service-accounts/default/email"),
  ])
  return { region, serviceAccount }
}

async function metadataWithCache(now: () => number, probe: () => Promise<Metadata>): Promise<Metadata> {
  if (metadataCache && now() - metadataCache.at < METADATA_TTL_MS) return metadataCache.value ?? {}
  const value = await Promise.race<Metadata>([
    probe(),
    new Promise((resolve) => {
      setTimeout(() => resolve({}), METADATA_TIMEOUT_MS)
    }),
  ])
  metadataCache = { at: now(), value }
  return value
}

export const FIRESTORE_LOCATION_TIMEOUT_MS = 2_000

export type FirestoreLocationIO = {
  getAccessToken: () => Promise<string | undefined>
  fetchImpl: (
    url: string,
    init: { method: "GET"; headers: { Authorization: string }; signal: AbortSignal },
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>
}

function parseFirebaseConfig(env: Record<string, string | undefined>): { locationId?: string; projectId?: string } | undefined {
  const raw = env.FIREBASE_CONFIG
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { locationId?: unknown; projectId?: unknown }
    return {
      locationId: typeof parsed.locationId === "string" ? parsed.locationId : undefined,
      projectId: typeof parsed.projectId === "string" ? parsed.projectId : undefined,
    }
  } catch {
    return undefined
  }
}

function parseLocationId(env: Record<string, string | undefined>): string | undefined {
  return parseFirebaseConfig(env)?.locationId
}

/** Runtime project for the (default) database. Never a hardcoded project id. */
function projectIdForDatabaseLocation(env: Record<string, string | undefined>): string | undefined {
  const fromRuntime = deployedGcpProjectId(env)
  if (fromRuntime) return fromRuntime
  const projectId = parseFirebaseConfig(env)?.projectId?.trim()
  return projectId || undefined
}

function databaseLocationUrl(projectId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent("(default)")}`
}

async function defaultAccessToken(): Promise<string | undefined> {
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] })
  const client = await auth.getClient()
  const token = await client.getAccessToken()
  const value = typeof token === "string" ? token : token?.token
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

async function defaultLocationFetch(
  url: string,
  init: { method: "GET"; headers: { Authorization: string }; signal: AbortSignal },
): Promise<{ ok: boolean; json: () => Promise<unknown> }> {
  const res = await fetch(url, { method: init.method, headers: init.headers, signal: init.signal })
  if (!res.ok) {
    await res.body?.cancel()
    return { ok: false, json: async () => ({}) }
  }
  return { ok: true, json: () => res.json() as Promise<unknown> }
}

async function readLiveDatabaseLocation(
  reader: FirestoreLocationIO,
  projectId: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const accessToken = await reader.getAccessToken()
  if (!accessToken) return undefined
  const res = await reader.fetchImpl(databaseLocationUrl(projectId), {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  })
  if (!res.ok) return undefined
  const body = (await res.json()) as { locationId?: unknown }
  if (typeof body.locationId !== "string") return undefined
  const locationId = body.locationId.trim()
  return locationId || undefined
}

/**
 * FIREBASE_CONFIG.locationId when the project has one; otherwise the live
 * (default) database location. A failed or timed-out read stays unknown
 * (fail closed). SIKANDER_FIRESTORE_LOCATION / FIRESTORE_LOCATION are not
 * deploy-contract inputs, so they are not a source.
 */
async function resolveDatabaseLocation(
  env: Record<string, string | undefined>,
  io: FirestoreLocationIO | undefined,
): Promise<string | undefined> {
  const configured = parseLocationId(env)?.trim()
  if (configured) return configured
  const projectId = projectIdForDatabaseLocation(env)
  if (!projectId) return undefined
  const reader = io ?? { getAccessToken: defaultAccessToken, fetchImpl: defaultLocationFetch }
  const controller = new AbortController()
  let finishTimeout: (value: undefined) => void = () => undefined
  const timedOut = new Promise<undefined>((resolve) => {
    finishTimeout = resolve
  })
  const timer = setTimeout(() => {
    controller.abort()
    finishTimeout(undefined)
  }, FIRESTORE_LOCATION_TIMEOUT_MS)
  try {
    return await Promise.race([readLiveDatabaseLocation(reader, projectId, controller.signal), timedOut])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    finishTimeout(undefined)
  }
}

export async function contractReport(deps?: {
  env?: Record<string, string | undefined>
  deployed?: boolean
  metadata?: () => Promise<Metadata>
  now?: () => number
  firestoreLocationIO?: FirestoreLocationIO
}): Promise<Record<ContractKey, Verdict>> {
  const env = deps?.env ?? process.env
  const deployed = deps?.deployed ?? isDeployedRuntime(env)
  const now = deps?.now ?? (() => Date.now())
  const meta = await metadataWithCache(now, deps?.metadata ?? defaultMetadataProbe)

  const ingressForCheck =
    env.SIKANDER_INGRESS_SETTINGS !== undefined && env.SIKANDER_INGRESS_SETTINGS !== ""
      ? env.SIKANDER_INGRESS_SETTINGS
      : INGRESS_SETTINGS
  const synthEnv = { ...env, SIKANDER_INGRESS_SETTINGS: ingressForCheck }
  const contractCodes = deployContractViolations(synthEnv, { deployed })
  const proxyOk = !contractCodes.some(
    (c) => c === "proxy_hops_invalid" || c === "proxy_trust_with_open_ingress" || c === "gclb_ingress_without_trusted_hop"
  )

  const locationId = await resolveDatabaseLocation(env, deps?.firestoreLocationIO)
  const regionVerdict = regionVerdictFromMetadata(meta.region)
  const dbVerdict: Verdict = locationId ? (locationId === REGION ? "ok" : "violated") : "unknown"
  const profileBind = runtimeProjectMatchesDeployProfile(env)
  const expectedSa = expectedRuntimeServiceAccountEmail(env, deployed)
  let identityVerdict: Verdict =
    meta.serviceAccount === undefined || expectedSa === undefined
      ? "unknown"
      : meta.serviceAccount === expectedSa
        ? "ok"
        : "violated"
  if (profileBind === "violated") identityVerdict = "violated"
  else if (deployed && !env.SIKANDER_DEPLOY_PROFILE?.trim()) {
    identityVerdict = "unknown"
  } else if (deployed && env.SIKANDER_DEPLOY_PROFILE?.trim() && profileBind === "unknown") {
    identityVerdict = "unknown"
  }

  const ingressVerdict: Verdict = deployed
    ? ingressForCheck === DEPLOYED_API_INGRESS
      ? "ok"
      : ingressForCheck
        ? "violated"
        : "unknown"
    : "unknown"

  const requiredEnv: Verdict = deployed
    ? env.SIKANDER_INGRESS_SETTINGS && (["ALLOW_ALL", "ALLOW_INTERNAL_ONLY", "ALLOW_INTERNAL_AND_GCLB"] as const).includes(env.SIKANDER_INGRESS_SETTINGS as Ingress)
      ? "ok"
      : "violated"
    : "unknown"

  return {
    region: regionVerdict,
    database_location: dbVerdict,
    ingress: ingressVerdict,
    proxy_trust: proxyOk ? "ok" : "violated",
    required_env: requiredEnv,
    runtime_identity: identityVerdict,
  }
}

export type HealthHandlerDeps = Parameters<typeof contractReport>[0] & Parameters<typeof dependencyReport>[0]

/** Process-up **liveness** only: no metadata, contract or dependency I/O. */
export function createLivenessHandler() {
  return (_req: Request, res: Response): void => {
    res.status(200).json({ status: "ok", probe: "liveness" })
  }
}

export const livenessHandler = createLivenessHandler()

/**
 * `GET /health` on the `health` Cloud Function is the **readiness** probe: deploy contract plus
 * Firestore and the `jobWorker` Cloud Tasks queue. It returns HTTP 503 when any required check fails.
 * Use export `healthLive` (`GET` on that function URL) for **liveness** (no dependency I/O).
 */
export function createHealthHandler(deps?: HealthHandlerDeps) {
  return async (_req: Request, res: Response): Promise<void> => {
    const env = deps?.env ?? process.env
    const deployed = deps?.deployed ?? isDeployedRuntime(env)
    const contract = await contractReport(deps)
    const dependencies = await dependencyReport(deps)
    const violated = Object.values(contract).some((v) => v === "violated")
    const unknownWhenDeployed = deployed && Object.values(contract).some((v) => v === "unknown")
    const dependencyFailed =
      dependencies !== null && Object.values(dependencies).some((v) => v === "failed")
    const unhealthy = violated || unknownWhenDeployed || dependencyFailed
    const failed = (Object.keys(contract) as ContractKey[]).filter((key) => {
      const verdict = contract[key]
      return verdict === "violated" || (deployed && verdict === "unknown")
    })
    const body: {
      status: "ok" | "unhealthy"
      region: string
      failed?: ContractKey[]
      dependencies?: Record<DependencyKey, DependencyVerdict>
    } = {
      status: unhealthy ? "unhealthy" : "ok",
      region: REGION,
    }
    if (unhealthy && failed.length > 0) body.failed = failed
    if (dependencies) body.dependencies = dependencies
    res.status(unhealthy ? 503 : 200).json(body)
  }
}

export const healthHandler = createHealthHandler()

export const health = onRequest(
  {
    ...RUNTIME_DEFAULTS,
    maxInstances: 2,
    timeoutSeconds: 60,
    ingressSettings: "ALLOW_ALL",
  },
  healthHandler
)

export const healthLive = onRequest(
  {
    ...RUNTIME_DEFAULTS,
    maxInstances: 2,
    timeoutSeconds: 10,
    ingressSettings: "ALLOW_ALL",
  },
  livenessHandler
)
