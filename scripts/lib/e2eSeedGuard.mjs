/**
 * Hard stop for every script that creates a test user or privileged data.
 * Call requireE2eSeedTarget before initializeApp, createUser, or any other write.
 * The process exits 1 unless all of these hold:
 * - FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST are set and name
 *   127.0.0.1, localhost, or ::1 (not the rest of 127.0.0.0/8)
 * - the project id the script would use, and every project id in the environment,
 *   is one demo- or test project id
 * - GOOGLE_APPLICATION_CREDENTIALS is unset and no service-account credential is set
 *
 * A blank value is unset. Refusal text never includes the credential or the project id.
 */

const DEMO_SEED_PROJECT_ID = "demo-sikander"
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const PROJECT_KEYS = [
  "GCLOUD_PROJECT",
  "GOOGLE_CLOUD_PROJECT",
  "FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "GCP_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
]
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"])

function trimmed(value) {
  return typeof value === "string" ? value.trim() : ""
}

function portOk(portText) {
  if (!/^\d{1,5}$/.test(portText)) return false
  const port = Number(portText)
  return port >= 1 && port <= 65535
}

/** True only when the value names 127.0.0.1, localhost, or ::1, with an optional port. */
export function isLoopbackEmulatorHost(raw) {
  if (typeof raw !== "string") return false
  let value = raw.trim()
  if (value === "") return false
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(value)
  if (scheme) {
    const name = scheme[1].toLowerCase()
    if (name !== "http" && name !== "https") return false
    value = scheme[2]
  }
  if (value === "" || /[/?#@\\\s]/.test(value)) return false
  let hostname
  if (value.startsWith("[")) {
    const end = value.indexOf("]")
    if (end <= 1) return false
    hostname = value.slice(1, end)
    const rest = value.slice(end + 1)
    if (rest !== "" && !(rest.startsWith(":") && portOk(rest.slice(1)))) return false
  } else if (value.toLowerCase() === "::1") {
    hostname = "::1"
  } else {
    const colon = value.lastIndexOf(":")
    if (colon >= 0) {
      if (!portOk(value.slice(colon + 1))) return false
      hostname = value.slice(0, colon)
    } else {
      hostname = value
    }
  }
  const normalized = hostname.toLowerCase()
  if (normalized === "::1") return true
  if (hostname.includes(":")) return false
  return LOOPBACK_HOSTS.has(normalized)
}

/** A Firebase demo project (`demo-…`) or a project id with a `test` segment. */
export function isDemoOrTestProjectId(id) {
  if (typeof id !== "string" || !PROJECT_ID_RE.test(id)) return false
  if (id.startsWith("demo-")) return true
  return id.split("-").includes("test")
}

/**
 * The project id initializeApp would receive. An empty string is kept: the
 * seed scripts use `??`, so a set-but-blank GCLOUD_PROJECT is not the default.
 */
export function resolveSeedProjectId(env = process.env) {
  if (typeof env.GCLOUD_PROJECT === "string") return env.GCLOUD_PROJECT.trim()
  if (typeof env.FIREBASE_PROJECT_ID === "string") return env.FIREBASE_PROJECT_ID.trim()
  return DEMO_SEED_PROJECT_ID
}

function firebaseConfigProject(env) {
  const raw = env.FIREBASE_CONFIG
  if (typeof raw !== "string" || raw.trim() === "") return { projectId: "" }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { error: true }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { error: true }
  if (!Object.prototype.hasOwnProperty.call(parsed, "projectId")) return { projectId: "" }
  if (typeof parsed.projectId !== "string") return { error: true }
  return { projectId: parsed.projectId.trim() }
}

function projectIds(env) {
  const ids = []
  for (const key of PROJECT_KEYS) {
    const id = trimmed(env[key])
    if (id !== "") ids.push(id)
  }
  return ids
}

function hostRefusal(name, raw) {
  if (typeof raw !== "string" || raw.trim() === "") return `${name} is unset`
  if (!isLoopbackEmulatorHost(raw)) return `${name} is not a loopback address`
  return ""
}

function projectRefusal(env) {
  const config = firebaseConfigProject(env)
  if (config.error) return "FIREBASE_CONFIG is not usable"
  const resolved = resolveSeedProjectId(env)
  if (!isDemoOrTestProjectId(resolved)) return "project id is not a demo- or test project id"
  const ids = projectIds(env)
  if (config.projectId) ids.push(config.projectId)
  for (const id of ids) {
    if (!isDemoOrTestProjectId(id)) return "project id is not a demo- or test project id"
    if (id !== resolved) return "project id variables disagree"
  }
  return ""
}

function credentialRefusal(env) {
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.trim() === "") continue
    if (key === "GOOGLE_APPLICATION_CREDENTIALS") return "GOOGLE_APPLICATION_CREDENTIALS is set"
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.trim() === "") continue
    if (
      /SERVICE_ACCOUNT/i.test(key) ||
      key === "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE" ||
      key === "GOOGLE_GHA_CREDS_PATH"
    ) {
      return "a service-account credential is set"
    }
    if (/"type"\s*:\s*"service_account"/.test(value)) return "a service-account credential is set"
  }
  return ""
}

/** Null when the seed may run. Otherwise a reason that names no secret and no project id. */
export function seedTargetRefusal(env = process.env) {
  return (
    hostRefusal("FIRESTORE_EMULATOR_HOST", env.FIRESTORE_EMULATOR_HOST) ||
    hostRefusal("FIREBASE_AUTH_EMULATOR_HOST", env.FIREBASE_AUTH_EMULATOR_HOST) ||
    projectRefusal(env) ||
    credentialRefusal(env) ||
    null
  )
}

/**
 * Returns the project id to pass to initializeApp.
 * On refusal, writes one line to stderr and exits 1. The throw runs only when
 * a test replaces process.exit and that replacement returns.
 */
export function requireE2eSeedTarget(env = process.env, hooks = {}) {
  const failure = seedTargetRefusal(env)
  if (failure) {
    const line = `seed refuses to run: ${failure}\n`
    const write = hooks.write ?? ((text) => { process.stderr.write(text) })
    write(line)
    const exit = hooks.exit ?? process.exit
    exit(1)
    throw new Error(line.trim())
  }
  return resolveSeedProjectId(env)
}
