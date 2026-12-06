/**
 * S-02 / L2-314-02: a deployed build refuses a missing or non-https Functions
 * base URL on both the public and the server variable. A local dev profile
 * may use http. A Vercel preview with no profile may omit the URL.
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { connectSrc, scriptSrc, securityHeaders } from "@/lib/console/content-security-policy"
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
      "https://169.254.1.1",
      "https://169.254.0.0",
      "https://100.64.0.1",
      "https://100.127.255.255",
      "https://[::1]",
      "https://[0:0:0:0:0:0:0:1]",
      "https://[::ffff:8.8.8.8]",
      "https://[::ffff:127.0.0.1]",
      "https://foo.localhost",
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
      "https://169.255.1.1",
      "https://100.63.0.1",
      "https://100.128.0.1",
      "https://8.8.8.8",
      "https://notlocalhost.example.test",
    ]) {
      allows(both(value), value)
    }
  })

  it("ignores a local profile when VERCEL is set or VERCEL_ENV is production or preview, and keeps the CI path", () => {
    const local = "http://127.0.0.1:15001/demo/asia-south1/api"
    for (const profile of ["local", "dev", "development", "test"]) {
      refuses({ VERCEL: "1", SIKANDER_DEPLOY_PROFILE: profile }, `${profile} with VERCEL set`)
      refuses({ VERCEL_ENV: "production", SIKANDER_DEPLOY_PROFILE: profile }, `${profile} on production`)
      refuses({ VERCEL_ENV: "preview", SIKANDER_DEPLOY_PROFILE: profile }, `${profile} on preview`)
      allows(
        {
          NODE_ENV: "production",
          SIKANDER_DEPLOY_PROFILE: profile,
          NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: local,
          SIKANDER_FUNCTIONS_API_BASE_URL: local,
        },
        `${profile} CI path`
      )
    }
  })

  it("fails closed when VERCEL_ENV is PREVIEW or any unknown value", () => {
    refuses({ VERCEL: "1", VERCEL_ENV: "PREVIEW" }, "PREVIEW")
    refuses({ VERCEL: "1", VERCEL_ENV: "Preview" }, "Preview")
    refuses({ VERCEL: "1", VERCEL_ENV: "staging" }, "unknown VERCEL_ENV")
    refuses({ VERCEL_ENV: "PRODUCTION" }, "PRODUCTION")
    allows({ VERCEL: "1", VERCEL_ENV: "preview" }, "exact preview")
    allows(
      { NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "development" },
      "exact vercel development"
    )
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

  it("runs the fail-closed check when the Next config loads and builds headers from the environment", () => {
    expect(nextConfig).toContain("enforceFunctionsApiBaseUrlAtBuild(")
    expect(nextConfig).toContain("securityHeaders(process.env)")
    expect(nextConfig).not.toContain("http://127.0.0.1:*")
    expect(nextConfig).not.toContain("connect-src")
    expect(nextConfig).not.toContain("unsafe-eval")
    expect(nextConfig).not.toContain("https: wss:")
    const headers = securityHeaders({
      NODE_ENV: "production",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
    })
    expect(headers.map((header) => header.key)).toEqual([
      "Content-Security-Policy",
      "X-Frame-Options",
      "X-Content-Type-Options",
      "Referrer-Policy",
      "Permissions-Policy",
    ])
  })
})

const FIREBASE_CONNECT = [
  "https://identitytoolkit.googleapis.com",
  "https://securetoken.googleapis.com",
  "https://firebaseinstallations.googleapis.com",
  "https://firestore.googleapis.com",
  "https://firebase.googleapis.com",
  "https://www.googleapis.com",
  "https://accounts.google.com",
  "https://apis.google.com",
  "https://*.firebaseapp.com",
  "wss://*.firebaseio.com",
].join(" ")

const LOOPBACK_CONNECT = "http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*"

describe("content security policy by build environment", () => {
  function sources(directive: string): string[] {
    return directive.split(" ").slice(1)
  }

  it("sets an exact connect-src for local, CI, preview, Vercel production, staging, and prod", () => {
    const local = connectSrc({ NODE_ENV: "development" })
    expect(local).toBe(`connect-src 'self' ${LOOPBACK_CONNECT} ${FIREBASE_CONNECT}`)
    expect(scriptSrc({ NODE_ENV: "development" })).toBe("script-src 'self' 'unsafe-inline' 'unsafe-eval'")

    const ci = connectSrc({
      NODE_ENV: "production",
      SIKANDER_DEPLOY_PROFILE: "local",
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://127.0.0.1:15001/demo/asia-south1/api",
      SIKANDER_FUNCTIONS_API_BASE_URL: "http://127.0.0.1:15001/demo/asia-south1/api",
    })
    expect(ci).toBe(`connect-src 'self' ${LOOPBACK_CONNECT} http://127.0.0.1:15001 ${FIREBASE_CONNECT}`)
    expect(scriptSrc({ NODE_ENV: "production", SIKANDER_DEPLOY_PROFILE: "local" })).toContain("'unsafe-eval'")

    const preview = connectSrc({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview" })
    expect(preview).toBe(`connect-src 'self' ${FIREBASE_CONNECT}`)
    expect(scriptSrc({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview" })).toBe(
      "script-src 'self' 'unsafe-inline'"
    )

    const hosted = `connect-src 'self' ${HTTPS} ${FIREBASE_CONNECT}`
    const vercelProduction = { NODE_ENV: "production" as const, VERCEL: "1", VERCEL_ENV: "production" }
    expect(connectSrc({ ...vercelProduction, NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS })).toBe(hosted)
    expect(scriptSrc(vercelProduction)).toBe("script-src 'self' 'unsafe-inline'")
    expect(
      connectSrc({
        NODE_ENV: "production",
        SIKANDER_DEPLOY_PROFILE: "staging",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      })
    ).toBe(hosted)
    expect(
      connectSrc({
        NODE_ENV: "production",
        SIKANDER_DEPLOY_PROFILE: "production",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: HTTPS,
      })
    ).toBe(hosted)

    for (const directive of [preview, hosted]) {
      expect(sources(directive)).not.toContain("https:")
      expect(sources(directive)).not.toContain("wss:")
      expect(directive).not.toContain("127.0.0.1")
      expect(directive).not.toContain("localhost")
      expect(directive).not.toContain("ws://")
    }
    expect(sources(local)).not.toContain("https:")
    expect(sources(local)).not.toContain("wss:")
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
