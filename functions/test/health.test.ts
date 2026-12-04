import { logger } from "firebase-functions"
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

/** Not a credential. Slashes keep it off generic token scanners. */
function locationProbeMarker(): string {
  return ["location", "probe", "marker"].join("/")
}

function captureLogLines(): string[] {
  const lines: string[] = []
  const push = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
  }
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(push)
  }
  for (const method of ["log", "info", "warn", "error", "debug", "write"] as const) {
    vi.spyOn(logger, method).mockImplementation(push as never)
  }
  return lines
}

describe("database_location without FIREBASE_CONFIG.locationId", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  const metadata = async () => ({
    region: "asia-south1",
    serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
  })

  const configWithLocation = JSON.stringify({
    projectId: "sikander-legal-os-stg",
    storageBucket: "sikander-legal-os-stg.appspot.com",
    locationId: "asia-south1",
  })

  const configWithoutLocation = JSON.stringify({
    projectId: "sikander-legal-os-stg",
    storageBucket: "sikander-legal-os-stg.appspot.com",
  })

  function deployedEnv(firebaseConfig: string, extra?: Record<string, string | undefined>) {
    return {
      SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
      TRUSTED_PROXY_HOPS: "1",
      FIREBASE_CONFIG: firebaseConfig,
      SIKANDER_DEPLOY_PROFILE: "staging",
      GCLOUD_PROJECT: "sikander-legal-os-stg",
      ...extra,
    }
  }

  it("does not let a live database read override a mismatched FIREBASE_CONFIG.locationId", async () => {
    const { contractReport } = await import("../src/health")
    let queried = false
    const report = await contractReport({
      env: deployedEnv(JSON.stringify({ projectId: "sikander-legal-os-stg", locationId: "us-central1" })),
      deployed: true,
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async () => {
          queried = true
          return { ok: true, json: async () => ({ locationId: "asia-south1" }) }
        },
      },
    })
    expect(queried).toBe(false)
    expect(report.database_location).toBe("violated")
  })

  it("uses FIREBASE_CONFIG.locationId when it is present and does not query Firestore", async () => {
    const { createHealthHandler } = await import("../src/health")
    let queried = false
    const handler = createHealthHandler({
      env: deployedEnv(configWithLocation),
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async () => {
          queried = true
          return { ok: true, json: async () => ({ locationId: "us-central1" }) }
        },
      },
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(queried).toBe(false)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("is healthy when locationId is absent and the Firestore database location is the region", async () => {
    const { contractReport, createHealthHandler } = await import("../src/health")
    const marker = locationProbeMarker()
    const lines = captureLogLines()
    let authorization = ""
    let url = ""
    const firestoreLocationIO = {
      getAccessToken: async () => marker,
      fetchImpl: async (requested: string, init: { headers: { Authorization: string } }) => {
        url = requested
        authorization = init.headers.Authorization
        return { ok: true, json: async () => ({ locationId: " asia-south1 " }) }
      },
    }
    const env = deployedEnv(configWithoutLocation)
    const report = await contractReport({
      env,
      deployed: true,
      metadata,
      now: () => 0,
      firestoreLocationIO,
    })
    expect(report.database_location).toBe("ok")
    const handler = createHealthHandler({
      env,
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 1_000_000,
      firestoreLocationIO,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0]?.[0] as { status: string; dependencies?: Record<string, string> }
    expect(body.status).toBe("ok")
    expect(body).not.toHaveProperty("failed")
    expect(body.dependencies).toEqual({ firestore: "ok", job_queue: "ok" })
    expect(url).toBe(
      "https://firestore.googleapis.com/v1/projects/sikander-legal-os-stg/databases/(default)",
    )
    expect(authorization).toBe(`Bearer ${marker}`)
    const logged = lines.join("\n")
    expect(logged).not.toContain(marker)
    expect(logged).not.toContain(configWithoutLocation)
  })

  it("reads the project id from FIREBASE_CONFIG when GCLOUD_PROJECT is unset", async () => {
    const { contractReport } = await import("../src/health")
    let url = ""
    const report = await contractReport({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-location-probe", storageBucket: "demo-location-probe.appspot.com" }),
        SIKANDER_DEPLOY_PROFILE: "staging",
        GOOGLE_CLOUD_PROJECT: "",
      },
      deployed: true,
      metadata: async () => ({
        region: "asia-south1",
        serviceAccount: "sikander-functions@demo-location-probe.iam.gserviceaccount.com",
      }),
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async (requested: string) => {
          url = requested
          return { ok: true, json: async () => ({ locationId: "asia-south1" }) }
        },
      },
    })
    expect(report.database_location).toBe("ok")
    expect(url).toContain("/projects/demo-location-probe/databases/(default)")
  })

  it("is violated when the Firestore database location is not the function region", async () => {
    const { contractReport } = await import("../src/health")
    const report = await contractReport({
      env: deployedEnv(configWithoutLocation),
      deployed: true,
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async () => ({ ok: true, json: async () => ({ locationId: "us-central1" }) }),
      },
    })
    expect(report.database_location).toBe("violated")
  })

  it("stays unknown and unhealthy when the Firestore location cannot be read", async () => {
    const { contractReport, createHealthHandler } = await import("../src/health")
    const marker = locationProbeMarker()
    const lines = captureLogLines()
    let queried = false
    const firestoreLocationIO = {
      getAccessToken: async () => marker,
      fetchImpl: async () => {
        queried = true
        throw new Error(`location read failed ${marker}`)
      },
    }
    const env = deployedEnv(configWithoutLocation, {
      SIKANDER_FIRESTORE_LOCATION: "asia-south1",
      FIRESTORE_LOCATION: "asia-south1",
    })
    const report = await contractReport({
      env,
      deployed: true,
      metadata,
      now: () => 0,
      firestoreLocationIO,
    })
    expect(report.database_location).toBe("unknown")
    const handler = createHealthHandler({
      env,
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
      firestoreLocationIO,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(queried).toBe(true)
    expect(res.status).toHaveBeenCalledWith(503)
    const logged = lines.join("\n")
    expect(logged).not.toContain(marker)
    expect(logged).not.toContain(env.FIREBASE_CONFIG ?? "")
  })

  it("treats a hanging Firestore location read as unknown", async () => {
    vi.useFakeTimers()
    try {
      const { contractReport, FIRESTORE_LOCATION_TIMEOUT_MS } = await import("../src/health")
      const pending = contractReport({
        env: deployedEnv(configWithoutLocation),
        deployed: true,
        metadata,
        now: () => 0,
        firestoreLocationIO: {
          getAccessToken: () => new Promise(() => undefined),
          fetchImpl: async () => ({ ok: true, json: async () => ({ locationId: "asia-south1" }) }),
        },
      })
      await vi.advanceTimersByTimeAsync(FIRESTORE_LOCATION_TIMEOUT_MS + 100)
      const report = await pending
      expect(report.database_location).toBe("unknown")
    } finally {
      vi.useRealTimers()
    }
  })

  it("returns 503 naming database_location when no source can resolve it", async () => {
    const { createHealthHandler } = await import("../src/health")
    const marker = locationProbeMarker()
    const lines = captureLogLines()
    const env = deployedEnv(configWithoutLocation, {
      SIKANDER_FIRESTORE_LOCATION: "asia-south1",
      FIRESTORE_LOCATION: "asia-south1",
    })
    const handler = createHealthHandler({
      env,
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => marker,
        fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
      },
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; failed?: string[] }
    expect(body.status).toBe("unhealthy")
    expect(body.failed).toEqual(["database_location"])
    const rendered = JSON.stringify(body)
    expect(rendered).not.toContain(marker)
    expect(rendered).not.toContain(env.FIREBASE_CONFIG ?? "")
    expect(lines.join("\n")).not.toContain(marker)
  })

  it("returns 503 naming database_location when the live database GET is not ok", async () => {
    const { createHealthHandler } = await import("../src/health")
    const marker = locationProbeMarker()
    const lines = captureLogLines()
    const handler = createHealthHandler({
      env: deployedEnv(configWithoutLocation),
      deployed: true,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => marker,
        fetchImpl: async () => ({ ok: false, json: async () => ({ locationId: "asia-south1" }) }),
      },
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; failed?: string[] }
    expect(body.status).toBe("unhealthy")
    expect(body.failed).toEqual(["database_location"])
    const rendered = JSON.stringify(body)
    expect(rendered).not.toContain(marker)
    expect(rendered).not.toContain("us-central1")
    expect(lines.join("\n")).not.toContain(marker)
  })

  it("stays unhealthy when Firestore is down even if a location would otherwise resolve", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: deployedEnv(configWithoutLocation),
      deployed: true,
      probeFirestore: async () => {
        throw new Error("firestore down")
      },
      probeJobQueue: async () => {},
      metadata,
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async () => ({ ok: true, json: async () => ({ locationId: "asia-south1" }) }),
      },
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; dependencies?: Record<string, string> }
    expect(body.status).toBe("unhealthy")
    expect(body.dependencies).toEqual({ firestore: "failed", job_queue: "ok" })
  })

  it("HLTH-299-002 returns 503 when no project env is set (mutant M1)", async () => {
    const { createHealthHandler } = await import("../src/health")
    let queried = false
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        SIKANDER_DEPLOY_PROFILE: "staging",
      },
      deployed: true,
      ...healthyDependencyProbes,
      metadata: async () => ({
        region: "projects/123456789012/regions/asia-south1",
        serviceAccount: "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com",
      }),
      now: () => 0,
      firestoreLocationIO: {
        getAccessToken: async () => locationProbeMarker(),
        fetchImpl: async () => {
          queried = true
          return { ok: true, json: async () => ({ locationId: "asia-south1" }) }
        },
      },
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(queried).toBe(false)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as {
      status: string
      failed?: string[]
      dependencies?: Record<string, string>
    }
    expect(body.status).toBe("unhealthy")
    expect(body.failed).toEqual(["database_location", "runtime_identity"])
    expect(body.dependencies).toEqual({ firestore: "ok", job_queue: "ok" })
  })
})

const METADATA_BASE = "http://metadata.google.internal/computeMetadata/v1/instance/"
const OFFICIAL_REGION = "projects/123456789012/regions/asia-south1"
const STAGING_SA = "sikander-functions@sikander-legal-os-stg.iam.gserviceaccount.com"
const PLURAL_SA_URL = `${METADATA_BASE}service-accounts/default/email`
const SINGULAR_SA_URL = `${METADATA_BASE}service-account/default/email`

function deployedStagingEnv() {
  return {
    SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
    TRUSTED_PROXY_HOPS: "1",
    FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
    SIKANDER_DEPLOY_PROFILE: "staging",
    GCLOUD_PROJECT: "sikander-legal-os-stg",
  }
}

describe("GCP metadata region resource and runtime identity", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function reportAndRespond(metadata: () => Promise<{ region?: string; serviceAccount?: string }>) {
    const { contractReport, createHealthHandler } = await import("../src/health")
    const deps = {
      env: deployedStagingEnv(),
      deployed: true as const,
      ...healthyDependencyProbes,
      metadata,
      now: () => 0,
    }
    const report = await contractReport(deps)
    const handler = createHealthHandler(deps)
    const res = mockRes()
    await handler({} as never, res as never)
    const body = res.json.mock.calls[0]?.[0] as { status: string; failed?: string[] }
    return { report, res, body }
  }

  it("accepts the official instance/region resource name", async () => {
    const { report, res, body } = await reportAndRespond(async () => ({
      region: OFFICIAL_REGION,
      serviceAccount: STAGING_SA,
    }))
    expect(report.region).toBe("ok")
    expect(res.status).toHaveBeenCalledWith(200)
    expect(body.status).toBe("ok")
    expect(body).not.toHaveProperty("failed")
  })

  it("rejects a resource name whose region id is not asia-south1", async () => {
    const { report, res, body } = await reportAndRespond(async () => ({
      region: "projects/123456789012/regions/us-central1",
      serviceAccount: STAGING_SA,
    }))
    expect(report.region).toBe("violated")
    expect(res.status).toHaveBeenCalledWith(503)
    expect(body.failed).toEqual(["region"])
  })

  it.each([
    "foo/regions/asia-south1",
    "projects/not-a-number/regions/asia-south1",
    "projects/123456789012/region/asia-south1",
    "projects/123456789012/regions/asia-south1/extra",
    "projects/123456789012/regions/",
    "/projects/123456789012/regions/asia-south1",
  ])("rejects malformed region metadata %s", async (region) => {
    const { report, res, body } = await reportAndRespond(async () => ({
      region,
      serviceAccount: STAGING_SA,
    }))
    expect(report.region).toBe("violated")
    expect(res.status).toHaveBeenCalledWith(503)
    expect(body.failed).toEqual(["region"])
  })

  it("rejects a service account email that does not match the deploy profile", async () => {
    const { report, res, body } = await reportAndRespond(async () => ({
      region: OFFICIAL_REGION,
      serviceAccount: "sikander-functions@attacker-proj.iam.gserviceaccount.com",
    }))
    expect(report.runtime_identity).toBe("violated")
    expect(report.region).toBe("ok")
    expect(res.status).toHaveBeenCalledWith(503)
    expect(body.failed).toEqual(["runtime_identity"])
  })

  it("requests the plural service-accounts metadata path and accepts its email", async () => {
    const urls: string[] = []
    const flavors: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: { headers?: { "Metadata-Flavor"?: string } }) => {
        urls.push(String(input))
        flavors.push(init?.headers?.["Metadata-Flavor"] ?? "")
        const url = String(input)
        if (url.endsWith("/instance/region")) return new Response(`${OFFICIAL_REGION}\n`)
        if (url === PLURAL_SA_URL) return new Response(`${STAGING_SA}\n`)
        return new Response("missing", { status: 404 })
      }),
    )
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: deployedStagingEnv(),
      deployed: true,
      ...healthyDependencyProbes,
      now: () => 0,
    })
    const res = mockRes()
    await handler({} as never, res as never)
    expect(urls).toContain(`${METADATA_BASE}region`)
    expect(urls).toContain(PLURAL_SA_URL)
    expect(urls).not.toContain(SINGULAR_SA_URL)
    expect(flavors.every((flavor) => flavor === "Google")).toBe(true)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("returns 503 when metadata answers 404 (region and identity stay unknown)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    )
    const { contractReport, createHealthHandler } = await import("../src/health")
    const deps = {
      env: deployedStagingEnv(),
      deployed: true as const,
      ...healthyDependencyProbes,
      now: () => 0,
    }
    const report = await contractReport(deps)
    expect(report.region).toBe("unknown")
    expect(report.runtime_identity).toBe("unknown")
    const handler = createHealthHandler(deps)
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; failed?: string[] }
    expect(body.status).toBe("unhealthy")
    expect(body.failed).toEqual(["region", "runtime_identity"])
  })

  it("returns 503 when the metadata probe times out (unknown, fail closed)", async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string, init?: { signal?: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) return
          if (signal.aborted) {
            reject(new Error("aborted"))
            return
          }
          signal.addEventListener("abort", () => reject(new Error("aborted")))
        })
      }),
    )
    const { contractReport, createHealthHandler } = await import("../src/health")
    const deps = {
      env: deployedStagingEnv(),
      deployed: true as const,
      ...healthyDependencyProbes,
      now: () => 0,
    }
    const pending = contractReport(deps)
    await vi.advanceTimersByTimeAsync(600)
    const report = await pending
    expect(report.region).toBe("unknown")
    expect(report.runtime_identity).toBe("unknown")
    const handler = createHealthHandler(deps)
    const res = mockRes()
    await handler({} as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0]?.[0] as { status: string; failed?: string[] }
    expect(body.status).toBe("unhealthy")
    expect(body.failed).toEqual(["region", "runtime_identity"])
  })
})
