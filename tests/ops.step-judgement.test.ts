import { beforeEach, describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { judgeOpsCall, outcomeForStep, summariseOpsItems } from "@/lib/console/ops-step-judgement"

const savedKeys: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const name of PROVIDER_KEY_ENV_NAMES) {
    savedKeys[name] = process.env[name]
    delete process.env[name]
  }
})

describe("judgeOpsCall", () => {
  it("records success only for a 2xx JSON object that carries a body", () => {
    const recorded = judgeOpsCall({ step: "Read tenancy audit", status: 200, body: { items: [] } })
    expect(recorded.state).toBe("success")
    expect(recorded.success).toBe(true)
    expect(recorded.message).toContain("Recorded")
    expect(recorded.message).toContain("HTTP 200")

    const empty = judgeOpsCall({ step: "Read tenancy audit", status: 200, body: {} })
    expect(empty.success).toBe(false)
    expect(empty.state).toBe("unconfirmed")

    const html = judgeOpsCall({ step: "Read tenancy audit", status: 200, body: "<html>proxy</html>" })
    expect(html.success).toBe(false)
    expect(html.state).toBe("unconfirmed")
    expect(html.code).toBe("unreadable_body")
  })

  it("keeps 404, other 4xx, 5xx, network errors and switched-off calls distinct", () => {
    const missing = judgeOpsCall({ step: "Set target", status: 404, body: { error: "missing_package" } })
    expect(missing.state).toBe("not_found")
    expect(missing.success).toBe(false)
    expect(missing.message).toContain("Not found")
    expect(missing.message).toContain("HTTP 404")

    const client = judgeOpsCall({ step: "Set target", status: 422, body: { error: "validation_blocked" } })
    expect(client.state).toBe("client_error")
    expect(client.message).toContain("Client error")
    expect(client.message).toContain("HTTP 422")

    const server = judgeOpsCall({
      step: "Set target",
      status: 500,
      body: { error: { code: "upstream_failed" } },
    })
    expect(server.state).toBe("server_error")
    expect(server.code).toBe("upstream_failed")
    expect(server.message).toContain("Server error")
    expect(server.message).toContain("HTTP 500")

    const network = judgeOpsCall({ step: "Set target", status: 0, body: { error: { code: "request_failed" } } })
    expect(network.state).toBe("network_error")
    expect(network.message).toContain("Network error")

    const off = judgeOpsCall({
      step: "Batch E: set backup owner",
      status: 404,
      body: { error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" },
    })
    expect(off.state).toBe("switched_off")
    expect(off.success).toBe(false)
    expect(off.message).toContain("Switched off")
    expect(off.message).toContain("LEGACY_GOVERNANCE_CHAINS")
    expect(off.state).not.toBe(missing.state)
    expect(off.state).not.toBe(client.state)
    expect(off.state).not.toBe(server.state)
    expect(off.state).not.toBe(network.state)
  })

  it("counts a batch from the items that ran, with zero succeeded on an all-404 lattice", () => {
    const items = Array.from({ length: 37 }, (_, index) =>
      judgeOpsCall({ step: `Batch E item ${index + 1}`, status: 404, body: { error: "missing" } })
    )
    const summary = summariseOpsItems(items)
    expect(summary.state).toBe("not_found")
    expect(summary.text.startsWith("0 succeeded, 37 not found")).toBe(true)
    expect(summary.text).not.toContain("37 succeeded")
    const shown = outcomeForStep("Batch E action lattice executed", items)
    expect(shown.state).toBe("not_found")
    expect(shown.message).toBe(summary.text)
    expect(shown.message).not.toContain("executed")
  })

  it("does not report a switched-off action with the success name", () => {
    const item = judgeOpsCall({
      step: "Debt burndown target action sent",
      status: 404,
      body: { error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" },
    })
    const shown = outcomeForStep("Debt burndown target action sent", [item])
    expect(shown.state).toBe("switched_off")
    expect(shown.message).toContain("Switched off")
    expect(shown.message).not.toBe("Debt burndown target action sent")
  })
})
