/**
 * S-02: a staging or production build must refuse a missing or non-https
 * Functions base URL, and the client must keep a direct NEXT_PUBLIC_ read so
 * Next inlines the value. A CI `next build` sets NODE_ENV=production and does
 * not set VERCEL, so that shape stays a no-op.
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  FUNCTIONS_API_BASE_URL_BUILD_REFUSAL,
  enforceFunctionsApiBaseUrlAtBuild,
} from "@/lib/console/functions-api-base-url-build"

const ROOT = path.resolve(__dirname, "..")
const HTTPS = "https://lb.example.test"

function hosted(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    ...extra,
  }
}

describe("enforceFunctionsApiBaseUrlAtBuild", () => {
  it("does not throw for a CI next build that has no Vercel marker and no deploy profile", () => {
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild({ NODE_ENV: "production" })
    ).not.toThrow()
  })

  it("does not throw for vercel dev", () => {
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild({
        NODE_ENV: "development",
        VERCEL: "1",
        VERCEL_ENV: "development",
      })
    ).not.toThrow()
  })

  it("fails closed when the public URL is missing on staging or production", () => {
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild({ SIKANDER_DEPLOY_PROFILE: "staging" })
    ).toThrow(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild(
        hosted({ VERCEL_ENV: "preview", NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "  " })
      )
    ).not.toThrow()
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild(hosted({ SIKANDER_DEPLOY_PROFILE: "production" }))
    ).toThrow(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
  })

  it("fails a Vercel preview that sets a non-https URL, and allows a preview that omits it", () => {
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild({
        VERCEL: "1",
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      })
    ).toThrow(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild({ VERCEL: "1", VERCEL_ENV: "preview" })
    ).not.toThrow()
  })

  it("fails closed when the public URL is not https on staging or production", () => {
    for (const value of [
      "http://lb.example.test",
      "http://127.0.0.1:15001/demo/asia-south1/api",
      "ftp://lb.example.test",
      "lb.example.test",
    ]) {
      expect(() =>
        enforceFunctionsApiBaseUrlAtBuild(
          hosted({ NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: value })
        ),
        value
      ).toThrow(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    }
  })

  it("fails closed for a direct Cloud Functions or Cloud Run host even when it is https", () => {
    for (const value of [
      "https://asia-south1-sikander-legal-os-stg.cloudfunctions.net/api",
      "https://api-hash-as.a.run.app",
      "https://api.run.app",
    ]) {
      expect(() =>
        enforceFunctionsApiBaseUrlAtBuild(
          hosted({ NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: value })
        ),
        value
      ).toThrow(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    }
  })

  it("accepts an https load balancer URL and does not echo it", () => {
    expect(() =>
      enforceFunctionsApiBaseUrlAtBuild(
        hosted({ NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: `${HTTPS}/` })
      )
    ).not.toThrow()
    try {
      enforceFunctionsApiBaseUrlAtBuild(
        hosted({ NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test" })
      )
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toBe(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
      expect((err as Error).message).not.toContain("lb.example.test")
      expect((err as Error).message).not.toContain("NEXT_PUBLIC_")
    }
  })
})

describe("S-02 client inlining and next config", () => {
  const helper = readFileSync(path.join(ROOT, "lib/console/functions-emulator-url.ts"), "utf8")
  const nextConfig = readFileSync(path.join(ROOT, "next.config.ts"), "utf8")

  it("reads the public base URL as a direct process.env member so Next inlines it", () => {
    expect(helper).toContain("process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
  })

  it("runs the fail-closed check when the Next config loads", () => {
    expect(nextConfig).toContain("enforceFunctionsApiBaseUrlAtBuild(")
  })
})

describe("S-02 next config load", () => {
  const tsx = path.join(ROOT, "node_modules/tsx/dist/cli.mjs")

  function loadConfig(env: Record<string, string>): { status: number | null; text: string } {
    const result = spawnSync(process.execPath, [tsx, path.join(ROOT, "scripts/check-functions-base-url-build.ts"), "--load-config"], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...env,
      },
      encoding: "utf8",
    })
    return { status: result.status, text: `${result.stdout ?? ""}\n${result.stderr ?? ""}` }
  }

  it("fails a production config with no https URL, allows a preview that omits it, and passes an https URL", () => {
    const preview = loadConfig({
      VERCEL: "1",
      VERCEL_ENV: "preview",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
    })
    expect(preview.status, preview.text).toBe(0)

    const missing = loadConfig({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
    })
    expect(missing.status, missing.text).not.toBe(0)
    expect(missing.text).toContain(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)

    const http = loadConfig({
      SIKANDER_DEPLOY_PROFILE: "staging",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
    })
    expect(http.status, http.text).not.toBe(0)
    expect(http.text).toContain(FUNCTIONS_API_BASE_URL_BUILD_REFUSAL)
    expect(http.text).not.toContain("http://lb.example.test")

    const ok = loadConfig({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    })
    expect(ok.status, ok.text).toBe(0)

    const ci = loadConfig({ NODE_ENV: "production" })
    expect(ci.status, ci.text).toBe(0)
  }, 60_000)
})
