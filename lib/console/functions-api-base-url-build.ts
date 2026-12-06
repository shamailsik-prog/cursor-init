/**
 * Build-time gate for the public Functions base URL (S-02).
 *
 * Next inlines NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL only when the
 * client reads that member directly (lib/console/functions-emulator-url.ts).
 * On a staging or production build the value must already be an https load
 * balancer URL. A missing value, a non-https value, or a direct
 * cloudfunctions.net / run.app host fails the build.
 *
 * A CI `next build` sets NODE_ENV=production and does not set VERCEL or
 * SIKANDER_DEPLOY_PROFILE. That shape does not throw here.
 * The refusal text is fixed: it names neither the variable nor the value.
 */

export const FUNCTIONS_API_BASE_URL_BUILD_REFUSAL =
  "Functions API base URL is not an https load balancer URL"

export class FunctionsApiBaseUrlBuildError extends Error {
  constructor() {
    super(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    this.name = "FunctionsApiBaseUrlBuildError"
  }
}

export function isStagingOrProdFunctionsBuild(env: NodeJS.ProcessEnv): boolean {
  const profile = env.SIKANDER_DEPLOY_PROFILE?.trim()
  if (profile === "staging" || profile === "production") return true
  const vercelEnv = env.VERCEL_ENV?.trim()
  if (vercelEnv === "production" || vercelEnv === "preview") return true
  if ((env.VERCEL ?? "").trim() !== "" && vercelEnv !== "development") return true
  return false
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "")
  return (
    host === "cloudfunctions.net" ||
    host.endsWith(".cloudfunctions.net") ||
    host === "run.app" ||
    host.endsWith(".run.app")
  )
}

/** Fail a staging or production build. Other builds, including CI, return. */
export function enforceFunctionsApiBaseUrlAtBuild(env: NodeJS.ProcessEnv = process.env): void {
  if (!isStagingOrProdFunctionsBuild(env)) return
  const raw = env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL?.trim() ?? ""
  if (raw === "") throw new FunctionsApiBaseUrlBuildError()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new FunctionsApiBaseUrlBuildError()
  }
  if (url.protocol !== "https:") throw new FunctionsApiBaseUrlBuildError()
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new FunctionsApiBaseUrlBuildError()
  }
  if (isBlockedHost(url.hostname)) throw new FunctionsApiBaseUrlBuildError()
}
