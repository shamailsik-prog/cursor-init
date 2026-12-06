/**
 * CI check for the S-02 fail-closed Functions base URL.
 *
 * `--load-config` imports next.config.ts, which runs the build gate.
 * `--enforce` runs the gate against the current environment and prints only
 * the fixed refusal on failure.
 * With no flag, this process checks the gate matrix and the config load.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  FUNCTIONS_API_BASE_URL_BUILD_REFUSAL,
  enforceFunctionsApiBaseUrlAtBuild,
} from "../lib/console/functions-api-base-url-build"

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const HTTPS = "https://lb.example.test"

function assertThrows(env: NodeJS.ProcessEnv): void {
  try {
    enforceFunctionsApiBaseUrlAtBuild(env)
  } catch (err) {
    if (err instanceof Error && err.message === FUNCTIONS_API_BASE_URL_BUILD_REFUSAL) return
    throw err
  }
  throw new Error("expected the build gate to refuse")
}

async function loadConfig(): Promise<void> {
  const configUrl = pathToFileURL(path.join(ROOT, "next.config.ts")).href
  await import(configUrl)
}

function keptEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...extra,
  }
}

function loadConfigInChild(extra: Record<string, string>): { status: number | null; text: string } {
  const tsx = path.join(ROOT, "node_modules/tsx/dist/cli.mjs")
  const result = spawnSync(process.execPath, [tsx, path.join(ROOT, "scripts/check-functions-base-url-build.ts"), "--load-config"], {
    cwd: ROOT,
    env: keptEnv(extra),
    encoding: "utf8",
  })
  return { status: result.status, text: `${result.stdout ?? ""}\n${result.stderr ?? ""}` }
}

async function main(): Promise<void> {
  if (process.argv.includes("--load-config")) {
    await loadConfig()
    return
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

  assertThrows({ SIKANDER_DEPLOY_PROFILE: "staging" })
  assertThrows({
    SIKANDER_DEPLOY_PROFILE: "production",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
  })
  assertThrows({
    VERCEL: "1",
    VERCEL_ENV: "production",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "https://asia-south1-example.cloudfunctions.net/api",
  })
  enforceFunctionsApiBaseUrlAtBuild({ NODE_ENV: "production" })
  enforceFunctionsApiBaseUrlAtBuild({
    VERCEL: "1",
    VERCEL_ENV: "production",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
  })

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
  const http = loadConfigInChild({
    SIKANDER_DEPLOY_PROFILE: "staging",
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
  })
  if (http.status === 0 || !http.text.includes(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL) || http.text.includes("http://lb.example.test")) {
    throw new Error("staging build with an http functions URL did not fail closed")
  }
  const ok = loadConfigInChild({
    VERCEL: "1",
    VERCEL_ENV: "production",
    ...firebase,
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
  })
  if (ok.status !== 0) throw new Error(`https production config load failed\n${ok.text}`)
  const ci = loadConfigInChild({ NODE_ENV: "production" })
  if (ci.status !== 0) throw new Error(`CI-shaped config load failed\n${ci.text}`)
  process.stdout.write("functions base url build gate passed\n")
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : FUNCTIONS_API_BASE_URL_BUILD_REFUSAL
  process.stderr.write(`${message}\n`)
  process.exit(1)
})
