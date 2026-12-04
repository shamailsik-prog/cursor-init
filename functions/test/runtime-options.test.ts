import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { gcpProjectIdForDeployProfile } from "../src/deployManifestProfile"
import { NON_PROD_LIKE_PROFILES } from "../src/deployRuntimeProfile"
import {
  deployProjectIdFromEnv,
  isBareServiceAccountShorthand,
  runtimeServiceAccountEmail,
  runtimeServiceAccountEmailForProject,
} from "../src/runtimeOptions"

const LAYER_FLAGS = ["CORE_ENABLED", "LEGACY_GOVERNANCE_CHAINS", "L17_2_ENABLED"]
const BARE_SERVICE_ACCOUNT_SHORTHAND = /^[A-Za-z][A-Za-z0-9-]*@$/
// FA-D3C-002: p1CorpusEmbedding's caller is the corpus service in a separate cloud project (L17.12 step 65), so internal
// ingress cannot reach it; it is ALLOW_ALL, IAM-private (invoker "private") and verifies its OIDC caller in code.
const HTTP_ALLOW_ALL = ["api", "health", "healthLive", "p1CorpusEmbedding"] as const
const PROJECT_ENV_KEYS = ["SIKANDER_DEPLOY_PROFILE", "GCLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT", "FIREBASE_CONFIG"] as const

type Endpoint = {
  availableMemoryMb?: number | null
  concurrency?: number | null
  minInstances?: number | null
  maxInstances?: number | null
  serviceAccountEmail?: string | null
  timeoutSeconds?: number | null
  ingressSettings?: string | null
  httpsTrigger?: unknown
  eventTrigger?: unknown
  scheduleTrigger?: unknown
  taskQueueTrigger?: { invoker?: string[] }
}

function fullRuntimeServiceAccount(projectId: string): string {
  return `sikander-functions@${projectId}.iam.gserviceaccount.com`
}

describe("runtime service account email", () => {
  it("builds the full email from the project id and rejects a bare shorthand", () => {
    expect(runtimeServiceAccountEmailForProject("unit-project-a")).toBe(fullRuntimeServiceAccount("unit-project-a"))
    expect(isBareServiceAccountShorthand("sikander-functions@")).toBe(true)
    expect(isBareServiceAccountShorthand(fullRuntimeServiceAccount("unit-project-a"))).toBe(false)
    expect(() => runtimeServiceAccountEmailForProject("")).toThrow(/project id/i)
  })

  it("uses a known profile when every injected project id agrees, then GCLOUD_PROJECT, then FIREBASE_CONFIG", () => {
    const staging = gcpProjectIdForDeployProfile("staging")
    const production = gcpProjectIdForDeployProfile("production")
    expect(staging).toBeTruthy()
    expect(production).toBeTruthy()
    expect(staging).not.toBe(production)
    expect(staging).not.toBe("demo-sikander")
    expect(deployProjectIdFromEnv({ SIKANDER_DEPLOY_PROFILE: "staging", GCLOUD_PROJECT: staging })).toBe(staging)
    expect(deployProjectIdFromEnv({ SIKANDER_DEPLOY_PROFILE: "production" })).toBe(production)
    expect(deployProjectIdFromEnv({ GOOGLE_CLOUD_PROJECT: "unit-project-b" })).toBe("unit-project-b")
    expect(deployProjectIdFromEnv({ FIREBASE_CONFIG: JSON.stringify({ projectId: "emulator-project" }) })).toBe("emulator-project")
    expect(deployProjectIdFromEnv({ FIREBASE_CONFIG: "not-json", GCLOUD_PROJECT: "unit-project-c" })).toBe("unit-project-c")
    expect(runtimeServiceAccountEmail({ GCLOUD_PROJECT: "unit-project-a" })).toBe(fullRuntimeServiceAccount("unit-project-a"))
    expect(runtimeServiceAccountEmail({ SIKANDER_DEPLOY_PROFILE: "production" })).toBe(fullRuntimeServiceAccount(production!))
    expect(runtimeServiceAccountEmail({ SIKANDER_DEPLOY_PROFILE: "local", GCLOUD_PROJECT: "demo-sikander" })).toBe(
      fullRuntimeServiceAccount("demo-sikander"),
    )
  })

  it("throws when a known profile conflicts with an injected project id", () => {
    const staging = gcpProjectIdForDeployProfile("staging")!
    for (const env of [
      { SIKANDER_DEPLOY_PROFILE: "staging", GCLOUD_PROJECT: "demo-sikander" },
      { SIKANDER_DEPLOY_PROFILE: "staging", GOOGLE_CLOUD_PROJECT: "demo-sikander" },
      { SIKANDER_DEPLOY_PROFILE: "staging", FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-sikander" }) },
      { SIKANDER_DEPLOY_PROFILE: "staging", GCLOUD_PROJECT: staging, FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-sikander" }) },
    ]) {
      expect(() => runtimeServiceAccountEmail(env)).toThrow(/conflicts with process project demo-sikander/)
    }
  })

  it("throws at bake time for an unknown profile and for a missing project", () => {
    expect(() => runtimeServiceAccountEmail({ SIKANDER_DEPLOY_PROFILE: "stagng", GCLOUD_PROJECT: "demo-sikander" })).toThrow(
      /unknown deploy profile: stagng/,
    )
    expect(() => deployProjectIdFromEnv({})).toThrow(/project id is missing/)
    try {
      runtimeServiceAccountEmail({})
      throw new Error("missing project must throw")
    } catch (error) {
      expect(String(error)).toMatch(/project id is missing/)
      expect(String(error)).not.toContain("params.PROJECT_ID")
    }
  })
})

describe("F32 runtime options on every export", () => {
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const f of LAYER_FLAGS) {
      saved[f] = process.env[`SIKANDER_FLAG_${f}`]
      process.env[`SIKANDER_FLAG_${f}`] = "false"
    }
    for (const key of PROJECT_ENV_KEYS) {
      saved[key] = process.env[key]
    }
  })

  afterEach(() => {
    for (const f of LAYER_FLAGS) {
      if (saved[f] === undefined) delete process.env[`SIKANDER_FLAG_${f}`]
      else process.env[`SIKANDER_FLAG_${f}`] = saved[f]
    }
    for (const key of PROJECT_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    vi.resetModules()
  })

  async function loadIndex(): Promise<Record<string, { __endpoint?: Endpoint }>> {
    vi.resetModules()
    return (await import("../src/index")) as unknown as Record<string, { __endpoint?: Endpoint }>
  }

  // Audit F34 adds p1TraceExportReconciler, FA-D3C-002 adds p1CorpusEmbedding, audit F43 adds alertChecker and
  // alertEscalator, audit F36 adds eventFanoutReconciler, F44 adds healthLive, W1-L91 adds bulkUploadStagingSweep: 23 exports.
  it("pins memory, concurrency, identity, caps and ingress on all 23 exports", async () => {
    process.env.GCLOUD_PROJECT = "unit-project-a"
    delete process.env.SIKANDER_DEPLOY_PROFILE
    delete process.env.GOOGLE_CLOUD_PROJECT
    delete process.env.FIREBASE_CONFIG
    const runtimeAccount = fullRuntimeServiceAccount("unit-project-a")
    const index = await loadIndex()
    const names = Object.keys(index).sort()
    expect(names).toEqual([
      "alertChecker",
      "alertEscalator",
      "api",
      "auditOutboxReconciler",
      "bulkUploadStagingSweep",
      "d1AutoConfirmTick",
      "d1ConflictClientWritten",
      "d1ConflictIndexChunkWritten",
      "d1ConflictPartyWritten",
      "d1ConflictReindexTick",
      "eventFanoutReconciler",
      "health",
      "healthLive",
      "jobSweeper",
      "jobWorker",
      "ocrLegacySweep",
      "onEventCreated",
      "onJobCreated",
      "p1CorpusEmbedding",
      "p1ReservationReconciler",
      "p1TraceExportReconciler",
      "retentionApplyTick",
      "retentionDeletionWatch",
    ])

    for (const name of names) {
      const e = index[name].__endpoint
      expect(e, name).toBeDefined()
      expect([name, e!.availableMemoryMb], name).toEqual([name, 256])
      expect([name, e!.concurrency], name).toEqual([name, 1])
      expect([name, e!.minInstances], name).toEqual([name, 0])
      expect([name, e!.maxInstances], name).not.toEqual([name, null])
      expect([name, e!.serviceAccountEmail], name).toEqual([name, runtimeAccount])
      expect(isBareServiceAccountShorthand(String(e!.serviceAccountEmail)), name).toBe(false)
      expect([name, e!.timeoutSeconds], name).not.toEqual([name, null])
      if ((HTTP_ALLOW_ALL as readonly string[]).includes(name)) {
        if (name === "health" || name === "healthLive" || name === "p1CorpusEmbedding")
          expect([name, e!.ingressSettings]).toEqual([name, "ALLOW_ALL"])
      } else {
        expect([name, e!.ingressSettings], name).toEqual([name, "ALLOW_INTERNAL_ONLY"])
      }
    }

    expect(index.jobWorker.__endpoint!.taskQueueTrigger!.invoker).toEqual(["sikander-functions@"])
    expect((index.p1CorpusEmbedding.__endpoint!.httpsTrigger as { invoker?: string[] }).invoker).toEqual(["private"])

    const kinds = { schedule: 0, https: 0, task: 0, event: 0 }
    for (const name of names) {
      const e = index[name].__endpoint!
      if (e.scheduleTrigger) kinds.schedule += 1
      else if (e.taskQueueTrigger) kinds.task += 1
      else if (e.eventTrigger) kinds.event += 1
      else if (e.httpsTrigger) kinds.https += 1
      expect(e.serviceAccountEmail, name).toBe(runtimeAccount)
    }
    expect(kinds).toEqual({ schedule: 13, https: 4, task: 1, event: 5 })
  })

  it("fails when a scheduled function service account is the bare name@ shorthand", async () => {
    process.env.GCLOUD_PROJECT = "unit-project-a"
    delete process.env.SIKANDER_DEPLOY_PROFILE
    const index = await loadIndex()
    const scheduled = Object.entries(index).filter(([, fn]) => fn.__endpoint?.scheduleTrigger)
    expect(scheduled).toHaveLength(13)
    for (const [name, fn] of scheduled) {
      const serviceAccount = fn.__endpoint?.serviceAccountEmail
      expect(serviceAccount, name).toBe(fullRuntimeServiceAccount("unit-project-a"))
      expect(serviceAccount, name).not.toMatch(BARE_SERVICE_ACCOUNT_SHORTHAND)
    }
  })

  it("throws when the module loads with profile staging and GCLOUD_PROJECT demo-sikander", async () => {
    process.env.SIKANDER_DEPLOY_PROFILE = "staging"
    process.env.GCLOUD_PROJECT = "demo-sikander"
    delete process.env.GOOGLE_CLOUD_PROJECT
    delete process.env.FIREBASE_CONFIG
    await expect(loadIndex()).rejects.toThrow(/conflicts with process project demo-sikander/)
  })

  it("throws when the module loads with an unknown profile", async () => {
    process.env.SIKANDER_DEPLOY_PROFILE = "stagng"
    process.env.GCLOUD_PROJECT = "demo-sikander"
    await expect(loadIndex()).rejects.toThrow(/unknown deploy profile: stagng/)
  })

  it("throws when the module loads with no project", async () => {
    for (const key of PROJECT_ENV_KEYS) delete process.env[key]
    await expect(loadIndex()).rejects.toThrow(/project id is missing/)
  })

  it("loads the route table with no project and does not resolve a service account", async () => {
    for (const key of PROJECT_ENV_KEYS) delete process.env[key]
    vi.resetModules()
    const routes = await import("../src/http/routes")
    expect(routes.ROUTES.length).toBeGreaterThan(0)
    expect(() => routes.buildRouteTable(routes.ROUTES)).not.toThrow()
  })

  it("bakes the emulator service account for demo-sikander, not the staging project", async () => {
    const envFile = readFileSync(path.resolve(__dirname, "../.env.demo-sikander"), "utf8")
    const profile = envFile
      .split("\n")
      .find((line) => line.startsWith("SIKANDER_DEPLOY_PROFILE="))
      ?.slice("SIKANDER_DEPLOY_PROFILE=".length)
      .trim()
    expect(profile).toBeTruthy()
    expect(profile).not.toBe("staging")
    expect(NON_PROD_LIKE_PROFILES.has(profile!)).toBe(true)
    process.env.SIKANDER_DEPLOY_PROFILE = profile
    process.env.GCLOUD_PROJECT = "demo-sikander"
    process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: "demo-sikander" })
    delete process.env.GOOGLE_CLOUD_PROJECT
    const index = await loadIndex()
    const emulatorAccount = fullRuntimeServiceAccount("demo-sikander")
    const stagingAccount = fullRuntimeServiceAccount(gcpProjectIdForDeployProfile("staging")!)
    expect(emulatorAccount).not.toBe(stagingAccount)
    expect(index.jobSweeper.__endpoint?.serviceAccountEmail).toBe(emulatorAccount)
    expect(index.api.__endpoint?.serviceAccountEmail).toBe(emulatorAccount)
    expect(index.jobWorker.__endpoint?.serviceAccountEmail).toBe(emulatorAccount)
    expect(index.onJobCreated.__endpoint?.serviceAccountEmail).toBe(emulatorAccount)
  })
})
