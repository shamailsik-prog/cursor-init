import { afterEach, describe, expect, it, vi } from "vitest"

function mockRes() {
  const res = { status: vi.fn(), json: vi.fn() }
  res.status.mockReturnValue(res)
  return res
}

const healthyDependencyProbes = {
  probeFirestore: async () => {},
  probeJobQueue: async () => {},
}

describe("health runtime identity without GCP project (R117-005)", () => {
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("responds 503 when deployed with profile but no runtime GCP project id", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
        SIKANDER_DEPLOY_PROFILE: "staging",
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
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("responds 503 when deployed without SIKANDER_DEPLOY_PROFILE even if GCLOUD_PROJECT is set", async () => {
    const { createHealthHandler } = await import("../src/health")
    const handler = createHealthHandler({
      env: {
        SIKANDER_INGRESS_SETTINGS: "ALLOW_INTERNAL_AND_GCLB",
        TRUSTED_PROXY_HOPS: "1",
        FIREBASE_CONFIG: '{"locationId":"asia-south1"}',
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
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "unhealthy" }))
  })
})
