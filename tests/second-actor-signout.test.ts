import { beforeEach, describe, expect, it, vi } from "vitest"

const signOut = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock("firebase/app", () => ({
  deleteApp: vi.fn(async () => undefined),
}))

vi.mock("firebase/auth", () => ({
  connectAuthEmulator: vi.fn(),
  initializeAuth: vi.fn(() => ({ app: { name: "second-actor" } })),
  inMemoryPersistence: {},
  signOut,
}))

vi.mock("@/lib/console/firebase-client", () => ({
  firebaseAuthEmulatorHost: () => "",
  namedFirebaseApp: () => ({ name: "second-actor" }),
}))

import { publishLiveSession } from "@/lib/console/live-session"
import { secondActorAuth } from "@/lib/console/second-actor-auth"
import { bindSecondActorApproval } from "@/lib/console/second-actor-client"
import { registerSecondActorPrompt } from "@/lib/console/second-actor-prompt"

beforeEach(() => {
  signOut.mockClear()
  registerSecondActorPrompt(null)
  publishLiveSession({
    generation: 1,
    uid: "uid-a",
    idToken: "session-token",
    firmId: "firm-1",
    consistent: true,
  })
})

describe("second actor sign-out after the exchange", () => {
  it("signs the second actor out after a successful exchange", async () => {
    secondActorAuth()
    registerSecondActorPrompt(async () => ({ idToken: "second-token", uid: "uid-c" }))
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { opId?: string; preflight?: boolean }
      if (sent.preflight === true) {
        return new Response(JSON.stringify({ live: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ approvalId: "ap-1", nonce: "n-1", opId: sent.opId, secondUid: "uid-c" }), {
        status: 200,
      })
    })
    await bindSecondActorApproval(
      { action: "set_backup_owner", actorId: "uid-a", packageId: "pkg-1", backupOwnerId: "uid-a" },
      fetchImpl
    )
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it("signs the second actor out when the exchange is refused", async () => {
    secondActorAuth()
    registerSecondActorPrompt(async () => ({ idToken: "session-token", uid: "uid-a" }))
    await expect(
      bindSecondActorApproval(
        { action: "extend_breach_waiver", secondApproverId: "uid-a" },
        vi.fn(async () => new Response(JSON.stringify({ live: true }), { status: 200 }))
      )
    ).rejects.toThrow(/different person/)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})
