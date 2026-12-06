import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"

const verifyIdToken = vi.fn()

vi.mock("firebase-admin/app", () => ({
  getApps: () => [],
  initializeApp: () => ({ name: "test-app" }),
  applicationDefault: () => ({}),
}))
vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({ verifyIdToken }),
}))

import { POST as dualControlPost } from "@/app/api/p5/dual-control/route"
import { setSecondActorTicketStoreForTests } from "@/platform/auth/secondActorApproval"
import { resetSessionStateForTests } from "@/platform/p5/session"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { publishLiveSession } from "@/lib/console/live-session"
import { bindSecondActorApproval } from "@/lib/console/second-actor-client"
import { registerSecondActorPrompt } from "@/lib/console/second-actor-prompt"

const savedKeys: Record<string, string | undefined> = {}

function post(body: unknown) {
  return dualControlPost(
    new Request("http://127.0.0.1/api/p5/dual-control", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-partner-a",
        "X-Firm-Id": "firmA",
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    })
  )
}

beforeEach(() => {
  for (const name of PROVIDER_KEY_ENV_NAMES) {
    savedKeys[name] = process.env[name]
    delete process.env[name]
  }
  resetSessionStateForTests()
  resetRuntimeStoreForTests()
  vi.stubEnv("SIKANDER_AUTH_MODE", "firebase")
  vi.stubEnv("FIREBASE_PROJECT_ID", "demo-sikander")
  delete process.env.SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS
  verifyIdToken.mockReset()
  verifyIdToken.mockImplementation(async (token: string) => {
    if (token !== "token-partner-a" && token !== "token-partner-c") {
      throw new Error("Firebase ID token has invalid signature")
    }
    const uid = token === "token-partner-a" ? "partner_a" : "partner_c"
    return { uid, firmId: "firmA", role: "partner", clearanceLevel: "privileged" }
  })
  getRuntimeStore().users.set("partner_c", {
    id: "partner_c",
    firmId: "firmA",
    role: "partner",
    clearanceLevel: "privileged",
    active: true,
  })
  registerSecondActorPrompt(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
  setSecondActorTicketStoreForTests(null)
  registerSecondActorPrompt(null)
  resetSessionStateForTests()
  resetRuntimeStoreForTests()
  for (const name of PROVIDER_KEY_ENV_NAMES) {
    if (savedKeys[name] === undefined) delete process.env[name]
    else process.env[name] = savedKeys[name]
  }
})

describe("switched-off dual-control actions", () => {
  it("refuses the ticket on the server before an approval is issued", async () => {
    let issued = 0
    setSecondActorTicketStoreForTests({
      issue: async () => {
        issued += 1
        return { ok: true }
      },
      consume: async () => ({ ok: false, code: "second_actor_unbound" }),
    })
    const response = await post({
      idToken: "token-partner-c",
      opId: "op-off",
      step: "set_backup_owner",
      body: { action: "set_backup_owner", packageId: "pkg-1", backupOwnerId: "partner_c" },
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" })
    expect(issued).toBe(0)
    expect(getRuntimeStore().audit.some((entry) => entry.action === "second_actor_ticket")).toBe(false)
  })

  it("refuses a preflight the same way, still without a ticket", async () => {
    let issued = 0
    setSecondActorTicketStoreForTests({
      issue: async () => {
        issued += 1
        return { ok: true }
      },
      consume: async () => ({ ok: false, code: "second_actor_unbound" }),
    })
    const response = await post({ preflight: true, step: "extend_breach_waiver" })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" })
    expect(issued).toBe(0)
  })

  it("does not open the approver prompt or mint when the server says the action is switched off", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    let prompted = 0
    registerSecondActorPrompt(async () => {
      prompted += 1
      return { idToken: "second-token", uid: "uid-c" }
    })
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { preflight?: boolean; idToken?: string }
      expect(sent.preflight).toBe(true)
      expect(sent.idToken).toBeUndefined()
      return new Response(
        JSON.stringify({ error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" }),
        { status: 404, headers: { "content-type": "application/json" } }
      )
    })
    await expect(
      bindSecondActorApproval(
        { action: "set_backup_owner", actorId: "uid-a", packageId: "pkg-1", backupOwnerId: "uid-a" },
        fetchImpl,
        "Batch E: set backup owner"
      )
    ).rejects.toThrow(/Switched off/)
    expect(prompted).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
