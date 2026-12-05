/**
 * E2E-UI-001: the browser must receive the Functions base URL that was set at
 * build time. Next.js inlines NEXT_PUBLIC_* only for a direct
 * `process.env.NEXT_PUBLIC_...` read. A production build with no base URL
 * must fail closed, and must not call Functions on the Next origin.
 */
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { executeConsoleApiCall } from "@/lib/console/execute-console-api-call"
import { functionsApiBaseUrl } from "@/lib/console/functions-emulator-url"

const ROOT = path.resolve(__dirname, "..")
const MISSING = "Functions API base URL is not configured"
const PAGE_ORIGIN = "http://127.0.0.1:43127"

afterEach(() => {
  vi.unstubAllEnvs()
  delete (globalThis as { window?: unknown }).window
})

function withPageOrigin(origin: string): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { location: { origin } },
  })
}

describe("functionsApiBaseUrl", () => {
  it("fails closed in production when the base URL is unset, even if the page origin is available", () => {
    withPageOrigin(PAGE_ORIGIN)
    expect(() => functionsApiBaseUrl({ NODE_ENV: "production" })).toThrow(MISSING)
  })

  it("fails closed with no argument when a production process has no public base URL", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL", "")
    vi.stubEnv("SIKANDER_FUNCTIONS_API_BASE_URL", "")
    vi.stubEnv("FIREBASE_FUNCTIONS_EMULATOR_HOST", "")
    vi.stubEnv("FUNCTIONS_EMULATOR_HOST", "")
    vi.stubEnv("GCLOUD_PROJECT", "")
    vi.stubEnv("FIREBASE_PROJECT_ID", "")
    withPageOrigin(PAGE_ORIGIN)
    expect(() => functionsApiBaseUrl()).toThrow(MISSING)
  })

  it("does not use the Functions emulator host in production", () => {
    expect(() =>
      functionsApiBaseUrl({
        NODE_ENV: "production",
        FIREBASE_FUNCTIONS_EMULATOR_HOST: "127.0.0.1:15001",
        GCLOUD_PROJECT: "demo-sikander",
      })
    ).toThrow(MISSING)
  })

  it("fails closed through the ops console when production has no base URL", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL", "")
    vi.stubEnv("SIKANDER_FUNCTIONS_API_BASE_URL", "")
    vi.stubEnv("FIREBASE_FUNCTIONS_EMULATOR_HOST", "")
    vi.stubEnv("FUNCTIONS_EMULATOR_HOST", "")
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }))
    await expect(
      executeConsoleApiCall(
        { idToken: "token", firmId: "firmA" },
        { method: "GET", path: "/api/d1/clients", query: { view: "list", limit: 10 } },
        { functionsFetchImpl: fetchImpl }
      )
    ).rejects.toThrow(MISSING)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("does not fall back to the page origin in local dev when no base URL and no emulator are set", () => {
    withPageOrigin(PAGE_ORIGIN)
    expect(() => functionsApiBaseUrl({ NODE_ENV: "development" })).toThrow(MISSING)
    expect(() => functionsApiBaseUrl({ NODE_ENV: "test" })).toThrow(MISSING)
  })

  it("keeps the emulator default in local dev", () => {
    expect(
      functionsApiBaseUrl({
        NODE_ENV: "development",
        FIREBASE_FUNCTIONS_EMULATOR_HOST: "127.0.0.1:15001",
        GCLOUD_PROJECT: "demo-sikander",
      })
    ).toBe("http://127.0.0.1:15001/demo-sikander/asia-south1/api")
    expect(
      functionsApiBaseUrl({
        NODE_ENV: "test",
        FUNCTIONS_EMULATOR_HOST: "http://127.0.0.1:15001",
        FIREBASE_PROJECT_ID: "demo-sikander",
      })
    ).toBe("http://127.0.0.1:15001/demo-sikander/asia-south1/api")
  })

  it("uses an explicit public base URL and strips one trailing slash", () => {
    expect(
      functionsApiBaseUrl({
        NODE_ENV: "production",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "https://fn.example.test/",
        FIREBASE_FUNCTIONS_EMULATOR_HOST: "127.0.0.1:15001",
      })
    ).toBe("https://fn.example.test")
  })

  it("prefers the public base URL over the server one when a test injects both", () => {
    expect(
      functionsApiBaseUrl({
        SIKANDER_FUNCTIONS_API_BASE_URL: "https://server.example.test/",
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "https://console.example.test",
      })
    ).toBe("https://console.example.test")
  })
})

describe("E2E-UI-001 client source", () => {
  const helper = readFileSync(path.join(ROOT, "lib/console/functions-emulator-url.ts"), "utf8")
  const committee = readFileSync(path.join(ROOT, "app/foundation-console.tsx"), "utf8")

  it("reads the public base URL as a direct process.env member so Next inlines it", () => {
    expect(helper).toContain("process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
    expect(helper).not.toContain("window.location.origin")
    expect(helper).not.toContain("window.location?.origin")
  })

  it("shows the missing-base-url error on the Committee Brain tab", () => {
    expect(helper).toContain(MISSING)
    expect(committee).toContain("FunctionsApiBaseUrlError")
    expect(committee).toMatch(
      /setP1Error\(\s*err instanceof FunctionsApiBaseUrlError\s*\?\s*err\.message/
    )
  })
})
