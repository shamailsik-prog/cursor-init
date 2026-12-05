const REGION = "asia-south1"

/** Shown in the console when a Functions call has no base URL. Fixed text: no env names and no values. */
export const FUNCTIONS_API_BASE_URL_MISSING = "Functions API base URL is not configured"

export class FunctionsApiBaseUrlError extends Error {
  constructor() {
    super(FUNCTIONS_API_BASE_URL_MISSING)
    this.name = "FunctionsApiBaseUrlError"
  }
}

/**
 * Read each variable as its own member so the client bundle inlines
 * NEXT_PUBLIC_* and NODE_ENV. Passing `process.env` through would not:
 * Next.js replaces only the literal `process.env.NEXT_PUBLIC_...`.
 * Server-only names stay readable in Node (local dev and tests). They are
 * not NEXT_PUBLIC_, so the browser bundle does not receive their values.
 */
function inlinedFunctionsEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL:
      process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL,
    SIKANDER_FUNCTIONS_API_BASE_URL: process.env.SIKANDER_FUNCTIONS_API_BASE_URL,
    FIREBASE_FUNCTIONS_EMULATOR_HOST: process.env.FIREBASE_FUNCTIONS_EMULATOR_HOST,
    FUNCTIONS_EMULATOR_HOST: process.env.FUNCTIONS_EMULATOR_HOST,
    GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
  }
}

/**
 * Base URL for the deployed or emulated `api` HTTPS function (path suffix is `/api/...`).
 *
 * The browser reads `process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL` so Next
 * inlines it at build time. `env` is a test seam: production callers pass nothing.
 * A production build with no base URL throws. Local dev may use the Functions
 * emulator host. There is no fallback to the Next page origin.
 */
export function functionsApiBaseUrl(env?: NodeJS.ProcessEnv): string {
  const source = env ?? inlinedFunctionsEnv()
  const explicit =
    source.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL?.trim() ||
    source.SIKANDER_FUNCTIONS_API_BASE_URL?.trim()
  if (explicit) return explicit.replace(/\/$/, "")

  // The emulator host is a local-dev default. A production bundle must carry
  // the public URL; an emulator host must not receive that browser traffic.
  if (source.NODE_ENV !== "production") {
    const emulatorHost =
      source.FIREBASE_FUNCTIONS_EMULATOR_HOST?.trim() || source.FUNCTIONS_EMULATOR_HOST?.trim()
    if (emulatorHost) {
      const host = emulatorHost.replace(/^https?:\/\//, "")
      const project =
        source.GCLOUD_PROJECT?.trim() || source.FIREBASE_PROJECT_ID?.trim() || "demo-sikander"
      return `http://${host}/${project}/${REGION}/api`
    }
  }

  throw new FunctionsApiBaseUrlError()
}
