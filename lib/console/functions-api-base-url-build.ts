/**
 * Build-time gate for the Functions base URL (S-02, L2-314-02).
 *
 * Next inlines NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL only when the
 * client reads that member directly (lib/console/functions-emulator-url.ts).
 * The server forwarder is SIKANDER_FUNCTIONS_API_BASE_URL. A deployed build
 * must set both to the same https load balancer origin.
 *
 * Fail closed when any of these is true and either URL is missing or not
 * that origin:
 * - SIKANDER_DEPLOY_PROFILE is staging, stage, prod, or production
 *   (trim and lowercase; "Staging" is staging)
 * - the profile is set and is not a local dev profile
 * - the profile is local, dev, development, or test, and VERCEL is set
 *   or VERCEL_ENV is exactly production or preview
 * - VERCEL is set and VERCEL_ENV is unset
 * - VERCEL_ENV is production, or any value other than exactly preview
 *   or exactly development
 * - NODE_ENV=production and neither VERCEL_ENV nor a profile is set
 *
 * Local dev profiles are local, dev, development, and test. They do not
 * relax a build when VERCEL is set or VERCEL_ENV is exactly production or
 * preview. VERCEL_ENV is matched exactly after trim: PREVIEW is not preview.
 * VERCEL_ENV=development with no profile, and a development or test NODE_ENV
 * with no profile and no VERCEL, are local. A CI build
 * (NODE_ENV=production, a local profile, no VERCEL) stays local. http is
 * allowed only on a local build.
 *
 * A pull-request preview (VERCEL_ENV exactly preview) with no profile may
 * omit the URL. A value it does set must still be https. The Vercel
 * production environment of legal-os-staging is what serves staging, and
 * that environment must set SIKANDER_DEPLOY_PROFILE=staging.
 * Production (profile production) sets both variables to
 * https://api.nhslegal.com. Staging uses its own host.
 * The refusal text is fixed: it names neither the variable nor the value.
 */

export const FUNCTIONS_API_BASE_URL_BUILD_REFUSAL =
  "Functions API base URL is not an https load balancer URL"

const PUBLIC_URL = "NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL"
const SERVER_URL = "SIKANDER_FUNCTIONS_API_BASE_URL"

const LOCAL_PROFILES = new Set(["local", "dev", "development", "test"])

export class FunctionsApiBaseUrlBuildError extends Error {
  constructor() {
    super(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    this.name = "FunctionsApiBaseUrlBuildError"
  }
}

export function normalisedDeployProfile(env: NodeJS.ProcessEnv): string {
  return (env.SIKANDER_DEPLOY_PROFILE ?? "").trim().toLowerCase()
}

function vercelEnvExact(env: NodeJS.ProcessEnv): string {
  return (env.VERCEL_ENV ?? "").trim()
}

function vercelIsSet(env: NodeJS.ProcessEnv): boolean {
  return (env.VERCEL ?? "").trim() !== ""
}

/**
 * A local-type profile must not turn the gate off on a hosted build.
 * VERCEL set, or VERCEL_ENV exactly production or preview, ignores it.
 */
export function localProfileIgnoredOnHostedBuild(env: NodeJS.ProcessEnv): boolean {
  const profile = normalisedDeployProfile(env)
  if (!LOCAL_PROFILES.has(profile)) return false
  const vercelEnv = vercelEnvExact(env)
  if (vercelIsSet(env)) return true
  return vercelEnv === "production" || vercelEnv === "preview"
}

export function isLocalDevFunctionsBuild(env: NodeJS.ProcessEnv): boolean {
  if (localProfileIgnoredOnHostedBuild(env)) return false
  const profile = normalisedDeployProfile(env)
  if (LOCAL_PROFILES.has(profile)) return true
  if (profile !== "") return false
  const vercelEnv = vercelEnvExact(env)
  if (vercelEnv === "development") return true
  if (vercelEnv !== "") return false
  if (vercelIsSet(env)) return false
  return env.NODE_ENV === "development" || env.NODE_ENV === "test"
}

/** True when a missing URL must fail the build. */
export function requiresFunctionsApiBaseUrl(env: NodeJS.ProcessEnv): boolean {
  if (isLocalDevFunctionsBuild(env)) return false
  if (localProfileIgnoredOnHostedBuild(env)) return true
  const profile = normalisedDeployProfile(env)
  if (profile !== "") return true
  const vercelEnv = vercelEnvExact(env)
  if (vercelEnv === "preview") return false
  if (vercelEnv !== "") return true
  if (vercelIsSet(env)) return true
  return env.NODE_ENV === "production"
}

function hostLabels(hostname: string): string[] {
  return hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "")
    .split(".")
    .filter((label) => label !== "")
}

function labelsEndWith(hostname: string, suffix: string): boolean {
  const host = hostLabels(hostname)
  const tail = suffix.split(".")
  if (host.length < tail.length) return false
  return tail.every((label, index) => host[host.length - tail.length + index] === label)
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "")
}

function isIpv4MappedHost(hostname: string): boolean {
  return bareHost(hostname).startsWith("::ffff:")
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = bareHost(hostname)
  if (host === "localhost" || host === "::1") return true
  if (labelsEndWith(host, "localhost")) return true
  if (isIpv4MappedHost(host)) return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const octets = match.slice(1).map((part) => Number(part))
  if (octets.some((n) => n > 255)) return false
  const a = octets[0] ?? 0
  const b = octets[1] ?? 0
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function isBlockedHost(hostname: string): boolean {
  if (isPrivateOrLoopbackHost(hostname)) return true
  if (labelsEndWith(hostname, "cloudfunctions.net")) return true
  if (labelsEndWith(hostname, "run.app")) return true
  if (labelsEndWith(hostname, "vercel.app")) return true
  return false
}

function parseUrl(raw: string): URL {
  try {
    return new URL(raw)
  } catch {
    throw new FunctionsApiBaseUrlBuildError()
  }
}

function assertHttpsLoadBalancerUrl(raw: string): void {
  const url = parseUrl(raw)
  if (url.protocol !== "https:") throw new FunctionsApiBaseUrlBuildError()
  if (url.username !== "" || url.password !== "") throw new FunctionsApiBaseUrlBuildError()
  if (url.search !== "" || url.hash !== "") throw new FunctionsApiBaseUrlBuildError()
  if (url.pathname !== "/" && url.pathname !== "") throw new FunctionsApiBaseUrlBuildError()
  if (isBlockedHost(url.hostname)) throw new FunctionsApiBaseUrlBuildError()
}

function assertLocalDevUrl(raw: string): void {
  const url = parseUrl(raw)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FunctionsApiBaseUrlBuildError()
  if (url.username !== "" || url.password !== "") throw new FunctionsApiBaseUrlBuildError()
  if (url.search !== "" || url.hash !== "") throw new FunctionsApiBaseUrlBuildError()
}

function assertSameOrigin(left: string, right: string): void {
  const a = parseUrl(left)
  const b = parseUrl(right)
  if (a.origin !== b.origin) throw new FunctionsApiBaseUrlBuildError()
}

function readUrl(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  return typeof value === "string" ? value.trim() : ""
}

/**
 * Fail a deployed build when either Functions URL is missing or not an https
 * load balancer origin. A local dev profile may use http. A Vercel preview
 * with no profile may omit both. The two URLs must share an origin when both
 * are set.
 */
export function enforceFunctionsApiBaseUrlAtBuild(env: NodeJS.ProcessEnv = process.env): void {
  const publicUrl = readUrl(env, PUBLIC_URL)
  const serverUrl = readUrl(env, SERVER_URL)
  if (isLocalDevFunctionsBuild(env)) {
    if (publicUrl !== "") assertLocalDevUrl(publicUrl)
    if (serverUrl !== "") assertLocalDevUrl(serverUrl)
    if (publicUrl !== "" && serverUrl !== "") assertSameOrigin(publicUrl, serverUrl)
    return
  }
  if (requiresFunctionsApiBaseUrl(env)) {
    if (publicUrl === "" || serverUrl === "") throw new FunctionsApiBaseUrlBuildError()
    assertHttpsLoadBalancerUrl(publicUrl)
    assertHttpsLoadBalancerUrl(serverUrl)
    assertSameOrigin(publicUrl, serverUrl)
    return
  }
  if (publicUrl !== "") assertHttpsLoadBalancerUrl(publicUrl)
  if (serverUrl !== "") assertHttpsLoadBalancerUrl(serverUrl)
  if (publicUrl !== "" && serverUrl !== "") assertSameOrigin(publicUrl, serverUrl)
}
