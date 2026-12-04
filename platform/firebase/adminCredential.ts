/**
 * Server-only Firebase Admin credentials for the Next.js runtime.
 *
 * Vercel has no file to point GOOGLE_APPLICATION_CREDENTIALS at. When
 * FIREBASE_SERVICE_ACCOUNT_JSON is present (including a blank value), it is the
 * credential: the service-account JSON, or base64 of that JSON when the value
 * does not start with `{`. Callers pass the parsed fields to firebase-admin
 * `cert({ projectId, clientEmail, privateKey })`.
 *
 * Precedence: this variable, then the GOOGLE_APPLICATION_CREDENTIALS path
 * (application default reads that file), then application default itself
 * (metadata / ADC). A present value that is blank, the wrong account type, or
 * otherwise unusable fails closed and does not fall through. When
 * FIREBASE_PROJECT_ID, GOOGLE_CLOUD_PROJECT, or GCLOUD_PROJECT is set to a
 * non-blank value it must equal the JSON project id. A whitespace-only value
 * is unset. Any mismatch is the same failure, not an override. This module never logs
 * the value, and the error it throws does not contain it or name the variable.
 *
 * The `server-only` import is the Next.js guard: a client component that
 * reaches this module fails the build. The variable is not prefixed for the
 * browser bundle, and it is read only here.
 */
import "server-only"
import { createPrivateKey } from "node:crypto"

const SERVICE_ACCOUNT_JSON = "FIREBASE_SERVICE_ACCOUNT_JSON"
const PARSE_MESSAGE = "firebase service account credential is not configured"

export type ServiceAccountCertFields = {
  projectId: string
  clientEmail: string
  privateKey: string
}

export type AdminCredentialPlan =
  | { source: "service-account-json"; cert: ServiceAccountCertFields }
  | { source: "google-application-credentials" }
  | { source: "application-default" }

/** Thrown when the JSON variable is present but unusable. The message is fixed and names nothing. */
export class FirebaseServiceAccountParseError extends Error {
  constructor() {
    super(PARSE_MESSAGE)
    this.name = "FirebaseServiceAccountParseError"
  }
}

/**
 * True when the variable is present, including a blank or whitespace value.
 * A present value is set-but-invalid until it parses; it is not "unset".
 */
export function serviceAccountJsonConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof env[SERVICE_ACCOUNT_JSON] === "string"
}

/**
 * Choose the credential source. Throws FirebaseServiceAccountParseError when the
 * JSON variable is present but unusable, instead of falling through to a key file or ADC.
 */
export function selectFirebaseAdminCredential(env: NodeJS.ProcessEnv = process.env): AdminCredentialPlan {
  const raw = env[SERVICE_ACCOUNT_JSON]
  if (typeof raw === "string") {
    try {
      const certFields = parseServiceAccount(raw.trim())
      assertProjectIdAgrees(env, certFields.projectId)
      return { source: "service-account-json", cert: certFields }
    } catch (err) {
      if (err instanceof FirebaseServiceAccountParseError) throw err
      throw new FirebaseServiceAccountParseError()
    }
  }
  if (env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) return { source: "google-application-credentials" }
  return { source: "application-default" }
}

const PROJECT_ID_ENVS = ["FIREBASE_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"] as const

/** Each set, non-blank project-id variable must be the JSON project id. Whitespace is unset. */
function assertProjectIdAgrees(env: NodeJS.ProcessEnv, projectId: string): void {
  for (const name of PROJECT_ID_ENVS) {
    const fromEnv = env[name]
    if (typeof fromEnv !== "string") continue
    const trimmed = fromEnv.trim()
    if (trimmed === "" || trimmed === projectId) continue
    throw new FirebaseServiceAccountParseError()
  }
}

function parseServiceAccount(trimmed: string): ServiceAccountCertFields {
  const body = trimmed.replace(/^\uFEFF/, "")
  const jsonText = body.startsWith("{") ? body : decodeBase64(body)
  let value: unknown
  try {
    value = JSON.parse(jsonText)
  } catch {
    throw new FirebaseServiceAccountParseError()
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FirebaseServiceAccountParseError()
  }
  const rec = value as Record<string, unknown>
  if (rec.type !== "service_account") throw new FirebaseServiceAccountParseError()
  return {
    projectId: pickString(rec, "project_id", "projectId"),
    clientEmail: pickString(rec, "client_email", "clientEmail"),
    privateKey: pickPrivateKey(rec),
  }
}

function pickString(rec: Record<string, unknown>, snake: string, camel: string): string {
  const values = presentStrings(rec, snake, camel).map((value) => value.trim())
  if (values.length === 0 || values.some((value) => value === "")) throw new FirebaseServiceAccountParseError()
  if (values.some((value) => value !== values[0])) throw new FirebaseServiceAccountParseError()
  return values[0]
}

function pickPrivateKey(rec: Record<string, unknown>): string {
  const values = presentStrings(rec, "private_key", "privateKey").map((value) => value.replace(/\\n/g, "\n"))
  if (values.length === 0 || values.some((value) => value.trim() === "")) throw new FirebaseServiceAccountParseError()
  if (values.some((value) => value !== values[0])) throw new FirebaseServiceAccountParseError()
  const privateKey = values[0]
  try {
    createPrivateKey(privateKey)
  } catch {
    throw new FirebaseServiceAccountParseError()
  }
  return privateKey
}

function presentStrings(rec: Record<string, unknown>, snake: string, camel: string): string[] {
  const values: string[] = []
  for (const key of [snake, camel]) {
    if (!Object.prototype.hasOwnProperty.call(rec, key)) continue
    const value = rec[key]
    if (typeof value !== "string") throw new FirebaseServiceAccountParseError()
    values.push(value)
  }
  return values
}

function decodeBase64(body: string): string {
  const compact = body.replace(/\s+/g, "")
  if (compact.length < 4 || compact.length % 4 === 1) throw new FirebaseServiceAccountParseError()
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) throw new FirebaseServiceAccountParseError()
  const text = Buffer.from(compact, "base64").toString("utf8")
  if (text.length === 0 || text.includes("\uFFFD") || !text.trimStart().startsWith("{")) {
    throw new FirebaseServiceAccountParseError()
  }
  return text.trim()
}
