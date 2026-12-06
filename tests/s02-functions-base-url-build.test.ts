/**
 * S-02 / L2-314-02: a deployed build refuses a missing or non-https Functions
 * base URL on both the public and the server variable. A local dev profile
 * may use http. A Vercel preview with no profile may omit the URL.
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
const REFUSAL = FUNCTIONS_API_BASE_URL_BUILD_REFUSAL

function productionEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    ...extra,
  }
}

function both(url: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return productionEnv({
    NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: url,
    SIKANDER_FUNCTIONS_API_BASE_URL: url,
    ...extra,
  })
}

function refuses(env: NodeJS.ProcessEnv, label: string): void {
  expect(() => enforceFunctionsApiBaseUrlAtBuild(env), label).toThrow(REFUSAL)
}

function allows(env: NodeJS.ProcessEnv, label: string): void {
  expect(() => enforceFunctionsApiBaseUrlAtBuild(env), label).not.toThrow()
}

describe("enforceFunctionsApiBaseUrlAtBuild", () => {
  it("requires https on a NODE_ENV=production build, on VERCEL=1 with no VERCEL_ENV, and on a garbled profile", () => {
    refuses({ NODE_ENV: "production" }, "production-only")
    refuses({ NODE_ENV: "production", VERCEL: "1" }, "vercel without VERCEL_ENV")
    refuses({ SIKANDER_DEPLOY_PROFILE: "not-a-profile" }, "unknown profile")
    refuses({ SIKANDER_DEPLOY_PROFILE: "stag1ng" }, "garbled profile")
    refuses({ SIKANDER_DEPLOY_PROFILE: " STAGE " }, "cased staging")
    refuses({ SIKANDER_DEPLOY_PROFILE: "stage" }, "stage alias")
    refuses({ SIKANDER_DEPLOY_PROFILE: "PROD" }, "cased prod")
    refuses({ SIKANDER_DEPLOY_PROFILE: "production" }, "production profile")
    allows(
      {
        NODE_ENV: "production",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
        SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      },
      "production-only with both https origins"
    )
  })

  it("fails a preview that sets a staging or prod profile and no URL, and a production Vercel env with no URL", () => {
    refuses(
      { VERCEL: "1", VERCEL_ENV: "preview", SIKANDER_DEPLOY_PROFILE: "staging" },
      "preview staging"
    )
    refuses(
      { VERCEL: "1", VERCEL_ENV: "preview", SIKANDER_DEPLOY_PROFILE: "prod" },
      "preview prod"
    )
    refuses(productionEnv(), "VERCEL_ENV=production")
    allows({ VERCEL: "1", VERCEL_ENV: "preview" }, "preview may omit")
    allows(
      { NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "development" },
      "vercel dev"
    )
  })

  it("fails when the server URL is missing, http, or a different origin", () => {
    refuses(
      productionEnv({ NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS }),
      "server missing"
    )
    refuses(
      productionEnv({
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
        SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      }),
      "server http"
    )
    refuses(
      productionEnv({
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
        SIKANDER_FUNCTIONS_API_BASE_URL: "https://other.example.test",
      }),
      "origin mismatch"
    )
  })

  it("rejects a non-https scheme, userinfo, a query, and a fragment", () => {
    for (const value of [
      "http://lb.example.test",
      "ftp://lb.example.test",
      "lb.example.test",
      "https://user:pass@lb.example.test",
      "https://lb.example.test?x=1",
      "https://lb.example.test#frag",
    ]) {
      refuses(both(value), value)
    }
    allows(both("HTTPS://lb.example.test"), "uppercase scheme")
  })

  it("rejects a non-root path and accepts a trailing slash", () => {
    refuses(both(`${HTTPS}/api`), "path")
    refuses(both(`${HTTPS}/api/`), "path with slash")
    allows(both(HTTPS), "origin")
    allows(both(`${HTTPS}/`), "trailing slash")
  })

  it("rejects blocked hosts by label and private addresses, and allows a lookalike registrable name", () => {
    for (const value of [
      "https://asia-south1-sikander-legal-os-stg.cloudfunctions.net/api",
      "https://api.cloudfunctions.net",
      "https://api-hash-as.a.run.app",
      "https://api.run.app",
      "https://localhost",
      "https://127.0.0.1",
      "https://10.1.2.3",
      "https://172.16.0.1",
      "https://172.31.255.1",
      "https://192.168.1.1",
      "https://lb.example.test.vercel.app",
      "https://vercel.app",
    ]) {
      refuses(both(value), value)
    }
    for (const value of [
      "https://cloudfunctions.net.example.test",
      "https://notcloudfunctions.net",
      "https://run.app.example.test",
      "https://vercel.app.example.test",
      "https://172.15.0.1",
      "https://172.32.0.1",
      "https://192.169.0.1",
    ]) {
      allows(both(value), value)
    }
  })

  it("allows http only for a local dev profile, including a path", () => {
    const local = "http://127.0.0.1:15001/demo/asia-south1/api"
    allows(
      {
        NODE_ENV: "production",
        SIKANDER_DEPLOY_PROFILE: "local",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: local,
        SIKANDER_FUNCTIONS_API_BASE_URL: local,
      },
      "local profile"
    )
    allows({ NODE_ENV: "test" }, "test process")
    refuses(
      {
        NODE_ENV: "production",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: local,
        SIKANDER_FUNCTIONS_API_BASE_URL: local,
      },
      "http outside a local profile"
    )
  })

  it("does not echo the URL or the variable name", () => {
    try {
      enforceFunctionsApiBaseUrlAtBuild(both("http://lb.example.test"))
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toBe(REFUSAL)
      expect((err as Error).message).not.toContain("lb.example.test")
      expect((err as Error).message).not.toContain("NEXT_PUBLIC_")
      expect((err as Error).message).not.toContain("SIKANDER_FUNCTIONS_API_BASE_URL")
    }
  })
})

describe("S-02 client inlining and next config", () => {
  const helper = readFileSync(path.join(ROOT, "lib/console/functions-emulator-url.ts"), "utf8")
  const nextConfig = readFileSync(path.join(ROOT, "next.config.ts"), "utf8")

  it("reads the public base URL as a direct process.env member so Next inlines it", () => {
    expect(helper).toContain("process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
  })

  it("runs the fail-closed check when the Next config loads and sets the security headers", () => {
    expect(nextConfig).toContain("enforceFunctionsApiBaseUrlAtBuild(")
    expect(nextConfig).toContain("Content-Security-Policy")
    expect(nextConfig).toContain("X-Frame-Options")
    expect(nextConfig).toContain("X-Content-Type-Options")
    expect(nextConfig).toContain("Referrer-Policy")
    expect(nextConfig).toContain("Permissions-Policy")
  })
})

describe("S-02 next config load", () => {
  const tsx = path.join(ROOT, "node_modules/tsx/dist/cli.mjs")

  function loadConfig(input: Record<string, string>): { status: number | null; text: string } {
    const result = spawnSync(
      process.execPath,
      [tsx, path.join(ROOT, "scripts/check-functions-base-url-build.ts"), "--load-config"],
      {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ...input,
        },
        encoding: "utf8",
      }
    )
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
    expect(missing.text).toContain(REFUSAL)

    const raw = "http://lb.example.test"
    const http = loadConfig({
      SIKANDER_DEPLOY_PROFILE: "staging",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: raw,
      SIKANDER_FUNCTIONS_API_BASE_URL: raw,
    })
    expect(http.status, http.text).not.toBe(0)
    expect(http.text).toContain(REFUSAL)
    const host = new URL(raw).hostname
    expect(http.text.split(/[^A-Za-z0-9.-]+/).some((part) => part.toLowerCase() === host)).toBe(false)

    const bare = loadConfig({ NODE_ENV: "production" })
    expect(bare.status, bare.text).not.toBe(0)

    const ok = loadConfig({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    })
    expect(ok.status, ok.text).toBe(0)
  }, 60_000)
})
