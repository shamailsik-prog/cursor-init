import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { gcpProjectIdForDeployProfile } from "../src/deployManifestProfile"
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

  it("prefers a known manifest profile, then GCLOUD_PROJECT, then FIREBASE_CONFIG", () => {
    const staging = gcpProjectIdForDeployProfile("staging")
    const production = gcpProjectIdForDeployProfile("production")
    expect(staging).toBeTruthy()
    expect(production).toBeTruthy()
    expect(staging).not.toBe(production)
    expect(deployProjectIdFromEnv({ SIKANDER_DEPLOY_PROFILE: "staging", GCLOUD_PROJECT: "other-project" })).toBe(staging)
    expect(deployProjectIdFromEnv({ SIKANDER_DEPLOY_PROFILE: "production" })).toBe(production)
    expect(deployProjectIdFromEnv({ SIKANDER_DEPLOY_PROFILE: "no-such-profile", GCLOUD_PROJECT: "unit-project-a" })).toBe("unit-project-a")
    expect(deployProjectIdFromEnv({ GOOGLE_CLOUD_PROJECT: "unit-project-b" })).toBe("unit-project-b")
    expect(deployProjectIdFromEnv({ FIREBASE_CONFIG: JSON.stringify({ projectId: "emulator-project" }) })).toBe("emulator-project")
    expect(deployProjectIdFromEnv({ FIREBASE_CONFIG: "not-json", GCLOUD_PROJECT: "unit-project-c" })).toBe("unit-project-c")
    expect(deployProjectIdFromEnv({})).toBeUndefined()
    expect(runtimeServiceAccountEmail({ GCLOUD_PROJECT: "unit-project-a" })).toBe(fullRuntimeServiceAccount("unit-project-a"))
    expect(runtimeServiceAccountEmail({ SIKANDER_DEPLOY_PROFILE: "production" })).toBe(fullRuntimeServiceAccount(production!))
    expect(isBareServiceAccountShorthand(runtimeServiceAccountEmail({}))).toBe(false)
    expect(runtimeServiceAccountEmail({})).toContain("{{ params.PROJECT_ID }}")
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
  // alertEscalator, audit F36 adds eventFanoutReconciler, F44 adds healthLive, W1-L91 adds bulkUploadStagingSweep: 21 exports.
  it("pins memory, concurrency, identity, caps and ingress on all 21 exports", async () => {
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

  it("resolves the emulator project from FIREBASE_CONFIG and GCLOUD_PROJECT without throwing", async () => {
    delete process.env.SIKANDER_DEPLOY_PROFILE
    process.env.GCLOUD_PROJECT = "demo-sikander"
    process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: "demo-sikander" })
    const index = await loadIndex()
    expect(index.jobSweeper.__endpoint?.serviceAccountEmail).toBe(fullRuntimeServiceAccount("demo-sikander"))
    expect(index.api.__endpoint?.serviceAccountEmail).toBe(fullRuntimeServiceAccount("demo-sikander"))
    expect(index.jobWorker.__endpoint?.serviceAccountEmail).toBe(fullRuntimeServiceAccount("demo-sikander"))
    expect(index.onJobCreated.__endpoint?.serviceAccountEmail).toBe(fullRuntimeServiceAccount("demo-sikander"))
  })
})
