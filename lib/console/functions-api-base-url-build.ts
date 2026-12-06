/**
 * Build-time gate for the public Functions base URL (S-02).
 *
 * Next inlines NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL only when the
 * client reads that member directly (lib/console/functions-emulator-url.ts).
 * A staging or production build must already have an https load balancer URL.
 * That is `SIKANDER_DEPLOY_PROFILE` of staging or production, or
 * `VERCEL_ENV=production` (the staging project's production deployment).
 * A missing value, a non-https value, or a direct cloudfunctions.net / run.app
 * host fails that build.
 *
 * A pull-request preview (`VERCEL_ENV=preview`) may omit the URL: the load
 * balancer does not exist yet, and the deploy hold forbids setting one.
 * A preview that does set a value must still be https. A CI `next build`
 * sets NODE_ENV=production and does not set VERCEL or SIKANDER_DEPLOY_PROFILE.
 * That shape does not throw here.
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
  return env.VERCEL_ENV?.trim() === "production"
}

function isVercelPreviewBuild(env: NodeJS.ProcessEnv): boolean {
  const vercelEnv = env.VERCEL_ENV?.trim()
  if (vercelEnv === "preview") return true
  if (vercelEnv === "production" || vercelEnv === "development") return false
  return (env.VERCEL ?? "").trim() !== ""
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

function assertHttpsLoadBalancerUrl(raw: string): void {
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

/**
 * Fail a staging or production build when the public URL is missing or not
 * https. A Vercel preview may omit it. Any value a preview does set must be
 * https. CI, with no Vercel marker and no deploy profile, returns.
 */
export function enforceFunctionsApiBaseUrlAtBuild(env: NodeJS.ProcessEnv = process.env): void {
  const raw = env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL?.trim() ?? ""
  if (isStagingOrProdFunctionsBuild(env)) {
    if (raw === "") throw new FunctionsApiBaseUrlBuildError()
    assertHttpsLoadBalancerUrl(raw)
    return
  }
  if (isVercelPreviewBuild(env) && raw !== "") assertHttpsLoadBalancerUrl(raw)
}
