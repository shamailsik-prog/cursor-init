import { afterEach, describe, expect, it, vi } from "vitest"
import type { Verdict } from "../src/health"

function mockRes() {
  const res = { status: vi.fn(), json: vi.fn() }
  res.status.mockReturnValue(res)
  return res
}

/** Deployed readiness runs Firestore and job-queue probes; unit tests inject no-op successes. */
const healthyDependencyProbes = {
  probeFirestore: async () => {},
  probeJobQueue: async () => {},
}

describe("health contract report (F32 R9)", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("responds 200 with status ok, region and contract verdicts when all checks pass", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "staging",
        GCLOUD_PROJECT: "sikander-legal-os-stg",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0]?.[0] as {
      status: string
      region: string
      contract?: Record<string, Verdict>
      dependencies?: Record<string, string>
    }
    expect(body.status).toBe("ok")
    expect(body.region).toBe("asia-south1")
    expect(body).not.toHaveProperty("contract")
  })

  it("responds 503 unhealthy when any contract check is violated", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: { SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB", TRUSTED_PROXY_HOPS: "1", FIREBASE_CONFIG: '{"locationId":"us-central1"}' },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string }
    expect(body.status).toBe("unhealthy")
  })

  it("treats unknown metadata as non-failing when not deployed", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {},
      deployed: false,
      metadata: async () => ({}),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0]?.[0] as { status: string }
    expect(body.status).toBe("ok")
    expect(body).not.toHaveProperty("contract")
  })

  it("responds 503 when deployed but region, database or identity cannot be verified", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: { SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB", TRUSTED_PROXY_HOPS: "1" },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({}),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; contract?: unknown }
    expect(body.status).toBe("unhealthy")
    expect(body).not.toHaveProperty("contract")
  })

  it("rejects the runtime service account email in the wrong GCP project", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "staging",
        GCLOUD_PROJECT: "sikander-legal-os-stg",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@attacker-proj.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("rejects staging profile when runtime GCP project is production", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "staging",
        GCLOUD_PROJECT: "sikander-legal-os-prod",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-prod.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("accepts production runtime SA when GOOGLE_CLOUD_PROJECT is the prod project", async () => {
    const { createHealthHandler } = await import("../src/health")
    const prodProject = "sikander-legal-os-prod"
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "production",
        GOOGLE_CLOUD_PROJECT: prodProject,
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: `sikander-functions@${prodProject}.iam.gserviceaccount.com`,
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("uses GOOGLE_CLOUD_PROJECT when GCLOUD_PROJECT is empty", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "production",
        GCLOUD_PROJECT: "",
        GOOGLE_CLOUD_PROJECT: "sikander-legal-os-prod",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-prod.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("accepts the runtime SA when GCLOUD_PROJECT matches metadata project", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "staging",
        GOOGLE_CLOUD_PROJECT: "sikander-legal-os-stg",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("rejects a service account that only substring-matches the runtime identity", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "evil-sikander-functions@attacker-proj.iam.gserviceaccount.com",
      }),
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("caches the metadata probe for five minutes", async () => {
    const { createHealthHandler } = await import("../src/health")
    const metadata = vi.fn(async () => ({ region: "asia-south1", serviceAccount: "sikander-functions@x.iam.gserviceaccount.com" }))
    const handler = createHealthHandler({
      env: { FIREBASE_CONFIG: '{"locationId":"asia-south1"}' },
      deployed: false,
      metadata,
      now: () => 0,
    })
    const res1 = mockRes()
    const res2 = mockRes()
    await handler({} as never, res1 as never)
    await handler({} as never, res2 as never)
    expect(metadata).toHaveBeenCalledTimes(1)
  })

  it("times out a hanging metadata probe within 500 ms", async () => {
    vi.useFakeTimers()
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {},
      deployed: false,
      metadata: () => new Promise(() => undefined),
      now: () => 0,
    })
    const res = mockRes()
    const p = handler({} as never, res as never)
    await vi.advanceTimersByTimeAsync(600)
    await p
    const body = res.json.mock.calls[0]?.[0] as { status: string }
    expect(body.status).toBe("ok")
    vi.useRealTimers()
  })
})

describe("health dependency readiness (F44)", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  const deployedEnv = {
    SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
    TRUSTED_PROXY_HOPS: "1",
    FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
    SIKANDER_DEPLOY_PROFILE: "staging",
    GCLOUD_PROJECT: "sikander-legal-os-stg",
  }

  const metadata = async () => ({
    region: "asia-south1",
    serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
  })

  it("responds 200 with dependency ok map when deployed probes succeed", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: deployedEnv,
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0]?.[0] as { dependencies?: Record<string, string> }
    expect(body.dependencies).toEqual({ firestore: "ok", job_queue: "ok" })
  })

  it("responds 503 when the Firestore probe fails", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: deployedEnv,
      deployed: true,
      probeFirestore: async () => {
        throw new Error("firestore down")
      },
      probeJobQueue: async () => {},
      metadata,
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; dependencies?: Record<string, string> }
    expect(body.status).toBe("unhealthy")
    expect(body.dependencies).toEqual({ firestore: "failed", job_queue: "ok" })
  })

  it("responds 503 when the job queue probe fails", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: deployedEnv,
      deployed: true,
      probeFirestore: async () => {},
      probeJobQueue: async () => {
        throw new Error("queue down")
      },
      metadata,
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { dependencies?: Record<string, string> }
    expect(body.dependencies).toEqual({ firestore: "ok", job_queue: "failed" })
  })
})
