/**
 * Browser Firebase config.
 *
 * The demo project id and demo api key are allowed only in an explicit local
 * process: NODE_ENV is development or test, or an Auth emulator host is set,
 * and the process is not deployed. Deployed means NODE_ENV is production,
 * Vercel production or preview, VERCEL set to anything other than vercel dev,
 * or a Cloud Run, Functions, App Engine, or FIREBASE_CONFIG marker.
 *
 * Everywhere else NEXT_PUBLIC_FIREBASE_PROJECT_ID and
 * NEXT_PUBLIC_FIREBASE_API_KEY are required. The project id must equal each
 * set server project id (FIREBASE_PROJECT_ID, GOOGLE_CLOUD_PROJECT,
 * GCLOUD_PROJECT). That is the same exact, case-sensitive agreement the Admin
 * credential uses: whitespace is unset, a prefix is not a match, and the check
 * runs when NODE_ENV is production. The error is a fixed sentence and contains
 * neither value.
 *
 * Vercel production and preview builds run the check while both sides are
 * visible. A GitHub Actions `next build` does not set VERCEL, so it does not
 * throw here. The client still throws at init when the public values were
 * not inlined.
 */

const MISSING = "Firebase web client is not configured"
const MISMATCH = "Firebase web client project does not match the server project"

const SERVER_PROJECT_ID_ENVS = ["FIREBASE_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"] as const

export class FirebaseWebConfigError extends Error {
  constructor(kind: "missing" | "mismatch") {
    super(kind === "missing" ? MISSING : MISMATCH)
    this.name = "FirebaseWebConfigError"
  }
}

function assertProjectAgrees(env: NodeJS.ProcessEnv, projectId: string): void {
  for (const name of SERVER_PROJECT_ID_ENVS) {
    const fromEnv = env[name]
    if (typeof fromEnv !== "string") continue
    const trimmed = fromEnv.trim()
    if (trimmed === "" || trimmed === projectId) continue
    throw new FirebaseWebConfigError("mismatch")
  }
}

function isDeployedFirebaseWebMode(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV === "production") return true
  const vercelEnv = env.VERCEL_ENV?.trim()
  if (vercelEnv === "production" || vercelEnv === "preview") return true
  if ((env.VERCEL ?? "").trim() !== "" && vercelEnv !== "development") return true
  if ((env.K_SERVICE ?? "").trim()) return true
  if ((env.FUNCTION_TARGET ?? "").trim()) return true
  if ((env.FIREBASE_CONFIG ?? "").trim()) return true
  if ((env.GAE_SERVICE ?? "").trim()) return true
  return false
}

function isExplicitLocalFirebaseWebMode(env: NodeJS.ProcessEnv): boolean {
  if (isDeployedFirebaseWebMode(env)) return false
  const emulator =
    env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST?.trim() || env.FIREBASE_AUTH_EMULATOR_HOST?.trim()
  if (emulator) return true
  return env.NODE_ENV === "development" || env.NODE_ENV === "test"
}

export function resolveFirebaseWebConfig(env: NodeJS.ProcessEnv): { projectId: string; apiKey: string } {
  const publicProject = env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? ""
  const publicKey = env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() ?? ""
  if (!isExplicitLocalFirebaseWebMode(env)) {
    if (publicProject === "" || publicKey === "") throw new FirebaseWebConfigError("missing")
    assertProjectAgrees(env, publicProject)
    return { projectId: publicProject, apiKey: publicKey }
  }
  const projectId =
    publicProject ||
    env.FIREBASE_PROJECT_ID?.trim() ||
    env.GOOGLE_CLOUD_PROJECT?.trim() ||
    env.GCLOUD_PROJECT?.trim() ||
    "demo-sikander"
  const apiKey = publicKey || "demo-api-key"
  assertProjectAgrees(env, projectId)
  return { projectId, apiKey }
}

function isVercelHostedBuild(env: NodeJS.ProcessEnv): boolean {
  const vercelEnv = env.VERCEL_ENV?.trim()
  if (vercelEnv === "production" || vercelEnv === "preview") return true
  if ((env.VERCEL ?? "").trim() !== "" && vercelEnv !== "development") return true
  return false
}

/** Fail a Vercel production or preview build. Other builds, including CI, are left to init. */
export function enforceFirebaseWebConfigAtBuild(env: NodeJS.ProcessEnv = process.env): void {
  if (!isVercelHostedBuild(env)) return
  resolveFirebaseWebConfig(env)
}
