/**
 * CI check for the S-02 fail-closed Functions base URL.
 *
 * `--load-config` spawns scripts/load-next-config.ts, which statically
 * imports next.config.ts. `--enforce` runs the gate against the current
 * environment and prints only the fixed refusal on failure.
 * With no flag, this process checks the gate matrix and the config load.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import {
  FUNCTIONS_API_BASE_URL_BUILD_REFUSAL,
  enforceFunctionsApiBaseUrlAtBuild,
} from "../lib/console/functions-api-base-url-build"

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const HTTPS = "https://lb.example.test"

function nodeEnvOf(value: string | undefined): "development" | "production" | "test" {
  if (value === "development" || value === "test") return value
  return "production"
}

function env(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    ...extra,
    NODE_ENV: nodeEnvOf(extra.NODE_ENV),
  }
}

function assertThrows(input: NodeJS.ProcessEnv): void {
  try {
    enforceFunctionsApiBaseUrlAtBuild(input)
  } catch (err) {
    if (err instanceof Error && err.message === FUNCTIONS_API_BASE_URL_BUILD_REFUSAL) return
    throw err
  }
  throw new Error("expected the build gate to refuse")
}

function namesHost(text: string, raw: string): boolean {
  const host = new URL(raw).hostname.toLowerCase()
  return text.split(/[^A-Za-z0-9.-]+/).some((part) => part.toLowerCase() === host)
}

function loadConfigInChild(extra: Record<string, string>): { status: number | null; text: string } {
  const tsx = path.join(ROOT, "node_modules/tsx/dist/cli.mjs")
  const result = spawnSync(
    process.execPath,
    [tsx, path.join(ROOT, "scripts/check-functions-base-url-build.ts"), "--load-config"],
    {
      cwd: ROOT,
      env: env(extra),
      encoding: "utf8",
    }
  )
  return { status: result.status, text: `${result.stdout ?? ""}\n${result.stderr ?? ""}` }
}

function main(): void {
  if (process.argv.includes("--load-config")) {
    const tsx = path.join(ROOT, "node_modules/tsx/dist/cli.mjs")
    const result = spawnSync(process.execPath, [tsx, path.join(ROOT, "scripts/load-next-config.ts")], {
      cwd: ROOT,
      env: process.env,
      encoding: "utf8",
    })
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    process.exit(result.status ?? 1)
  }
  if (process.argv.includes("--enforce")) {
    try {
      enforceFunctionsApiBaseUrlAtBuild(process.env)
    } catch (err) {
      const message = err instanceof Error ? err.message : FUNCTIONS_API_BASE_URL_BUILD_REFUSAL
      process.stderr.write(`${message}\n`)
      process.exit(1)
    }
    return
  }

  assertThrows(env({ SIKANDER_DEPLOY_PROFILE: "staging" }))
  assertThrows(env({ SIKANDER_DEPLOY_PROFILE: " STAGE " }))
  assertThrows(env({ SIKANDER_DEPLOY_PROFILE: "stage" }))
  assertThrows(env({ SIKANDER_DEPLOY_PROFILE: "PROD" }))
  assertThrows(env({ SIKANDER_DEPLOY_PROFILE: "not-a-profile" }))
  assertThrows(env({ VERCEL: "1" }))
  assertThrows(env({ VERCEL: "1", SIKANDER_DEPLOY_PROFILE: "local" }))
  assertThrows(env({ VERCEL: "1", VERCEL_ENV: "preview", SIKANDER_DEPLOY_PROFILE: "dev" }))
  assertThrows(env({ VERCEL_ENV: "production", SIKANDER_DEPLOY_PROFILE: "test" }))
  assertThrows(env({ VERCEL: "1", VERCEL_ENV: "PREVIEW" }))
  assertThrows(env({ VERCEL: "1", VERCEL_ENV: "nope" }))
  assertThrows(env({ NODE_ENV: "production" }))
  assertThrows(
    env({
      SIKANDER_DEPLOY_PROFILE: "production",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
    })
  )
  assertThrows(
    env({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "https://asia-south1-example.cloudfunctions.net/api",
      SIKANDER_FUNCTIONS_API_BASE_URL: "https://asia-south1-example.cloudfunctions.net/api",
    })
  )
  assertThrows(
    env({
      VERCEL: "1",
      VERCEL_ENV: "preview",
      SIKANDER_DEPLOY_PROFILE: "staging",
    })
  )
  enforceFunctionsApiBaseUrlAtBuild(
    env({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    })
  )
  enforceFunctionsApiBaseUrlAtBuild(
    env({
      NODE_ENV: "production",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    })
  )
  enforceFunctionsApiBaseUrlAtBuild(
    env({
      NODE_ENV: "production",
      SIKANDER_DEPLOY_PROFILE: "local",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://127.0.0.1:15001/demo/asia-south1/api",
    })
  )

  const firebase = {
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
    NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
  }
  const preview = loadConfigInChild({ VERCEL: "1", VERCEL_ENV: "preview", ...firebase })
  if (preview.status !== 0) {
    throw new Error(`preview build with no functions URL failed\n${preview.text}`)
  }
  const missing = loadConfigInChild({ VERCEL: "1", VERCEL_ENV: "production", ...firebase })
  if (missing.status === 0 || !missing.text.includes(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)) {
    throw new Error("production build with no functions URL did not fail closed")
  }
  const bare = loadConfigInChild({ NODE_ENV: "production" })
  if (bare.status === 0 || !bare.text.includes(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)) {
    throw new Error("NODE_ENV=production with no functions URL did not fail closed")
  }
  const raw = "http://lb.example.test"
  const http = loadConfigInChild({
    SIKANDER_DEPLOY_PROFILE: "staging",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: raw,
    SIKANDER_FUNCTIONS_API_BASE_URL: raw,
  })
  if (http.status === 0 || !http.text.includes(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL) || namesHost(http.text, raw)) {
    throw new Error("staging build with an http functions URL did not fail closed")
  }
  const ok = loadConfigInChild({
    VERCEL: "1",
    VERCEL_ENV: "production",
    ...firebase,
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
  })
  if (ok.status !== 0) throw new Error(`https production config load failed\n${ok.text}`)
  const compiled = loadConfigInChild({
    NODE_ENV: "production",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
  })
  if (compiled.status !== 0) throw new Error(`production-shaped config load failed\n${compiled.text}`)
  process.stdout.write("functions base url build gate passed\n")
}

try {
  main()
} catch (err) {
  const message = err instanceof Error ? err.message : FUNCTIONS_API_BASE_URL_BUILD_REFUSAL
  process.stderr.write(`${message}\n`)
  process.exit(1)
}
