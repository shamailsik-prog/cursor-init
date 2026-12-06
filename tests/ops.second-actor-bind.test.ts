import { afterEach, describe, expect, it, vi } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { publishLiveSession } from "@/lib/console/live-session"
import { bindSecondActorApproval } from "@/lib/console/second-actor-client"
import { registerSecondActorPrompt } from "@/lib/console/second-actor-prompt"

for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]

function ticketFetch() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as { opId?: string; preflight?: boolean }
    if (sent.preflight === true) {
      return new Response(JSON.stringify({ live: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(
      JSON.stringify({ approvalId: "ap-1", nonce: "n-1", opId: sent.opId, secondUid: "uid-c" }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  })
}

function mintInit(fetchImpl: ReturnType<typeof ticketFetch>): RequestInit {
  const call = fetchImpl.mock.calls.find((entry) => {
    const sent = JSON.parse(String((entry[1] as RequestInit | undefined)?.body)) as { preflight?: boolean }
    return sent.preflight !== true
  })
  if (!call?.[1]) throw new Error("mint call missing")
  return call[1] as RequestInit
}

afterEach(() => {
  registerSecondActorPrompt(null)
})

describe("ops second-actor bind", () => {
  it("sends the session bearer and rewrites the second actor", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    registerSecondActorPrompt(async () => ({ idToken: "second-token", uid: "uid-c" }))
    const fetchImpl = ticketFetch()
    const body = await bindSecondActorApproval(
      { action: "record_closure_attestation", actorId: "uid-a", secondReviewerId: "uid-a" },
      fetchImpl
    )
    expect(body).toMatchObject({
      actorId: "uid-a",
      secondReviewerId: "uid-c",
      secondActorApproval: { approvalId: "ap-1", nonce: "n-1" },
    })
    const init = mintInit(fetchImpl)
    const sent = JSON.parse(String(init.body)) as { idToken: string; step: string; opId: string }
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer session-token")
    expect(new Headers(init.headers).get("x-firm-id")).toBe("firm-1")
    expect(new Headers(init.headers).get("idempotency-key")).toBe(sent.opId)
    expect(sent.idToken).toBe("second-token")
    expect(sent.step).toBe("record_closure_attestation")
    expect((body as { secondActorApproval: { opId: string } }).secondActorApproval.opId).toBe(sent.opId)
  })

  it("sends the session firm in X-Firm-Id when the body names another firm", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    registerSecondActorPrompt(async () => ({ idToken: "second-token", uid: "uid-c" }))
    const fetchImpl = ticketFetch()
    await bindSecondActorApproval(
      {
        action: "set_backup_owner",
        actorId: "uid-a",
        packageId: "pkg-1",
        backupOwnerId: "uid-a",
        firmId: "firm-other",
      },
      fetchImpl
    )
    const init = mintInit(fetchImpl)
    expect(new Headers(init.headers).get("x-firm-id")).toBe("firm-1")
  })

  it("leaves an ordinary step on the session alone", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    const fetchImpl = vi.fn()
    const body = { action: "dispatch_update", actorId: "uid-a" }
    expect(await bindSecondActorApproval(body, fetchImpl)).toBe(body)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("mints once when the same step is submitted twice together", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    registerSecondActorPrompt(async () => ({ idToken: "second-token", uid: "uid-c" }))
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { opId?: string; preflight?: boolean }
      if (sent.preflight === true) {
        return new Response(JSON.stringify({ live: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      await gate
      return new Response(JSON.stringify({ approvalId: "ap-1", nonce: "n-1", opId: sent.opId, secondUid: "uid-c" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const body = { action: "set_backup_owner", actorId: "uid-a", packageId: "pkg-1", backupOwnerId: "uid-a" }
    const first = bindSecondActorApproval(body, fetchImpl)
    const second = bindSecondActorApproval({ ...body }, fetchImpl)
    release()
    const [left, right] = await Promise.all([first, second])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(left).toEqual(right)
    const third = await bindSecondActorApproval({ ...body }, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(third).toMatchObject({ secondActorApproval: { approvalId: "ap-1" } })
  })

  it("refuses to reuse the signed-in person as the second actor", async () => {
    publishLiveSession({
      generation: 1,
      uid: "uid-a",
      idToken: "session-token",
      firmId: "firm-1",
      consistent: true,
    })
    registerSecondActorPrompt(async () => ({ idToken: "session-token", uid: "uid-a" }))
    await expect(
      bindSecondActorApproval(
        { action: "extend_breach_waiver", secondApproverId: "uid-a" },
        vi.fn(async () => new Response(JSON.stringify({ live: true }), { status: 200, headers: { "content-type": "application/json" } }))
      )
    ).rejects.toThrow("different person")
  })
})
