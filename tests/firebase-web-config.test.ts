/**
 * SEC-302-001: the browser Firebase client must not fall back to the demo
 * project outside an explicit local or emulator process, and its project id
 * must match the server project ids with the same exact agreement as #302.
 * Fixtures are labels, not credentials.
 */
import { readFileSync } from "node:fs"
import path from "node:path"
import { deleteApp, getApps } from "firebase/app"
import { afterEach, describe, expect, it, vi } from "vitest"
import { firebaseWebApp } from "@/lib/console/firebase-client"
import {
  enforceFirebaseWebConfigAtBuild,
  FirebaseWebConfigError,
  resolveFirebaseWebConfig,
} from "@/lib/console/firebase-web-config"

const PUBLIC_KEY = "public-web-key"

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(getApps().map((app) => deleteApp(app)))
})

function localEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: "test", ...extra }
}

describe("resolveFirebaseWebConfig", () => {
  it("uses the demo project and demo api key in an explicit local dev or test process", () => {
    expect(resolveFirebaseWebConfig(localEnv())).toEqual({
      projectId: "demo-sikander",
      apiKey: "demo-api-key",
    })
    expect(resolveFirebaseWebConfig(localEnv({ NODE_ENV: "development" }))).toEqual({
      projectId: "demo-sikander",
      apiKey: "demo-api-key",
    })
  })

  it("does not treat an emulator host as local when NODE_ENV is production", () => {
    expect(() =>
      resolveFirebaseWebConfig({
        NODE_ENV: "production",
        NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      })
    ).toThrow(FirebaseWebConfigError)
  })

  it("allows the demo fallback when the Auth emulator host is set and the process is not deployed", () => {
    expect(
      resolveFirebaseWebConfig(
        localEnv({ FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" })
      )
    ).toEqual({ projectId: "demo-sikander", apiKey: "demo-api-key" })
  })

  it("fails closed in production when a server project id is set but the public config is missing", () => {
    expect(() =>
      resolveFirebaseWebConfig({
        NODE_ENV: "production",
        FIREBASE_PROJECT_ID: "proj-stg",
        NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
      })
    ).toThrow(FirebaseWebConfigError)
  })

  it("fails closed in production when the public api key is missing", () => {
    expect(() =>
      resolveFirebaseWebConfig({
        NODE_ENV: "production",
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj-stg",
      })
    ).toThrow(FirebaseWebConfigError)
  })

  it("fails closed in production when the public web config is missing, without echoing a demo value", () => {
    let thrown: unknown
    try {
      resolveFirebaseWebConfig({ NODE_ENV: "production" })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(FirebaseWebConfigError)
    expect((thrown as Error).message).toBe("Firebase web client is not configured")
    expect((thrown as Error).message).not.toContain("demo-api-key")
    expect((thrown as Error).message).not.toContain("demo-sikander")
    expect((thrown as Error).message).not.toContain("NEXT_PUBLIC_")
  })

  it("fails closed on Vercel preview even when NODE_ENV is development", () => {
    expect(() =>
      resolveFirebaseWebConfig({ NODE_ENV: "development", VERCEL_ENV: "preview" })
    ).toThrow(FirebaseWebConfigError)
    expect(() =>
      resolveFirebaseWebConfig({ NODE_ENV: "development", VERCEL_ENV: "production" })
    ).toThrow(FirebaseWebConfigError)
  })

  it("fails closed when NODE_ENV is unset and no emulator host is set", () => {
    expect(() => resolveFirebaseWebConfig({})).toThrow(FirebaseWebConfigError)
  })

  it("accepts the public config in production when every set server project id matches", () => {
    expect(
      resolveFirebaseWebConfig({
        NODE_ENV: "production",
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj-stg",
        NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
        FIREBASE_PROJECT_ID: " proj-stg ",
        GOOGLE_CLOUD_PROJECT: "proj-stg",
        GCLOUD_PROJECT: "proj-stg",
      })
    ).toEqual({ projectId: "proj-stg", apiKey: PUBLIC_KEY })
  })

  it.each([
    ["proj", "proj-stg"],
    ["proj-stg", "proj"],
  ])(
    "rejects a prefix-near client project %s against server project %s in production",
    (clientProject, serverProject) => {
      let thrown: unknown
      try {
        resolveFirebaseWebConfig({
          NODE_ENV: "production",
          NEXT_PUBLIC_FIREBASE_PROJECT_ID: clientProject,
          NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
          FIREBASE_PROJECT_ID: serverProject,
        })
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(FirebaseWebConfigError)
      expect((thrown as Error).message).toBe(
        "Firebase web client project does not match the server project"
      )
      expect((thrown as Error).message).not.toContain("proj-stg")
      expect((thrown as Error).message).not.toContain(PUBLIC_KEY)
    }
  )

  it("rejects Proj-Stg against proj-stg in production", () => {
    expect(() =>
      resolveFirebaseWebConfig({
        NODE_ENV: "production",
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj-stg",
        NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
        GOOGLE_CLOUD_PROJECT: "Proj-Stg",
      })
    ).toThrow(FirebaseWebConfigError)
  })

  it("rejects a prefix-near project id in an explicit local process as well", () => {
    expect(() =>
      resolveFirebaseWebConfig(
        localEnv({
          NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj",
          FIREBASE_PROJECT_ID: "proj-stg",
        })
      )
    ).toThrow(FirebaseWebConfigError)
  })

  it("treats a whitespace-only server project id as unset", () => {
    expect(
      resolveFirebaseWebConfig(
        localEnv({
          NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj-stg",
          NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
          GCLOUD_PROJECT: " \n\t ",
        })
      )
    ).toEqual({ projectId: "proj-stg", apiKey: PUBLIC_KEY })
  })
})

describe("enforceFirebaseWebConfigAtBuild", () => {
  it("does not throw for a production build that is not a Vercel deploy", () => {
    expect(() => enforceFirebaseWebConfigAtBuild({ NODE_ENV: "production" })).not.toThrow()
  })

  it("fails a Vercel preview build when the public config is missing", () => {
    expect(() =>
      enforceFirebaseWebConfigAtBuild({ NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL: "1" })
    ).toThrow(FirebaseWebConfigError)
  })

  it("fails a Vercel production build on a prefix-near project id", () => {
    expect(() =>
      enforceFirebaseWebConfigAtBuild({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        VERCEL: "1",
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj",
        NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
        FIREBASE_PROJECT_ID: "proj-stg",
      })
    ).toThrow(FirebaseWebConfigError)
  })

  it("allows a Vercel production build when the public config matches the server project", () => {
    expect(() =>
      enforceFirebaseWebConfigAtBuild({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        VERCEL: "1",
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "proj-stg",
        NEXT_PUBLIC_FIREBASE_API_KEY: PUBLIC_KEY,
        FIREBASE_PROJECT_ID: "proj-stg",
        GOOGLE_CLOUD_PROJECT: "proj-stg",
        GCLOUD_PROJECT: "proj-stg",
      })
    ).not.toThrow()
  })

  it("fails closed when VERCEL is set and VERCEL_ENV is not development", () => {
    expect(() => enforceFirebaseWebConfigAtBuild({ VERCEL: "1" })).toThrow(FirebaseWebConfigError)
  })

  it("does not treat vercel dev as a hosted build", () => {
    expect(() =>
      enforceFirebaseWebConfigAtBuild({
        NODE_ENV: "development",
        VERCEL: "1",
        VERCEL_ENV: "development",
      })
    ).not.toThrow()
  })
})

describe("firebase web client source", () => {
  const client = readFileSync(path.join(__dirname, "../lib/console/firebase-client.ts"), "utf8")
  const config = readFileSync(path.join(__dirname, "../lib/console/firebase-web-config.ts"), "utf8")

  it("reads public config as direct members and does not name the service-account variable", () => {
    expect(client).toContain("process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID")
    expect(client).toContain("process.env.NEXT_PUBLIC_FIREBASE_API_KEY")
    expect(client).toContain("process.env.NODE_ENV")
    expect(client).not.toContain("FIREBASE_SERVICE_ACCOUNT_JSON")
    expect(config).not.toContain("FIREBASE_SERVICE_ACCOUNT_JSON")
    expect(client).not.toContain("demo-api-key")
  })
})

describe("firebaseWebApp", () => {
  it("throws in production before initializing when the public config is missing", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "")
    vi.stubEnv("VERCEL_ENV", "")
    vi.stubEnv("VERCEL", "")
    vi.stubEnv("FIREBASE_PROJECT_ID", "")
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
    vi.stubEnv("GCLOUD_PROJECT", "")
    expect(() => firebaseWebApp()).toThrow(FirebaseWebConfigError)
    expect(getApps()).toEqual([])
  })

  it("initializes with the public project in production when it matches the server", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "proj-stg")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", PUBLIC_KEY)
    vi.stubEnv("FIREBASE_PROJECT_ID", "proj-stg")
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
    vi.stubEnv("GCLOUD_PROJECT", "")
    vi.stubEnv("VERCEL_ENV", "")
    const app = firebaseWebApp()
    expect(app.options.projectId).toBe("proj-stg")
    expect(app.options.apiKey).toBe(PUBLIC_KEY)
  })

  it("keeps the demo project for an explicit local test process", () => {
    vi.stubEnv("NODE_ENV", "test")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "")
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "")
    vi.stubEnv("FIREBASE_PROJECT_ID", "")
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
    vi.stubEnv("GCLOUD_PROJECT", "")
    vi.stubEnv("VERCEL", "")
    vi.stubEnv("VERCEL_ENV", "")
    vi.stubEnv("K_SERVICE", "")
    vi.stubEnv("FIREBASE_CONFIG", "")
    const app = firebaseWebApp()
    expect(app.options.projectId).toBe("demo-sikander")
    expect(app.options.apiKey).toBe("demo-api-key")
  })
})
