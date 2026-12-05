import { readFileSync } from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"
import { executeConsoleApiCall } from "@/lib/console/execute-console-api-call"
import {
  guardedConsoleCall,
  isSessionSuperseded,
  publishLiveSession,
} from "@/lib/console/live-session"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("operator console authenticated fetch", () => {
  it("sends Authorization Bearer and X-Firm-Id on Next API calls", async () => {
    let capturedUrl = ""
    let capturedInit: RequestInit | undefined
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedInit = init
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    await executeConsoleApiCall(
      { idToken: "test-jwt-token", firmId: "firmA" },
      {
        method: "GET",
        path: "/api/d2/ops-reporting",
        query: { actorId: "partner_a", limit: 1 },
      },
      { fetchImpl }
    )
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(capturedUrl).toContain("/api/d2/ops-reporting")
    const headers = new Headers(capturedInit?.headers)
    expect(headers.get("Authorization")).toBe("Bearer test-jwt-token")
    expect(headers.get("X-Firm-Id")).toBe("firmA")
  })

  it("routes committee brain POST to Functions with the same auth headers", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL", "http://127.0.0.1:59991/e2e-ui-001")
    vi.stubEnv("SIKANDER_FUNCTIONS_API_BASE_URL", "")
    vi.stubEnv("FIREBASE_FUNCTIONS_EMULATOR_HOST", "")
    vi.stubEnv("FUNCTIONS_EMULATOR_HOST", "")
    let capturedUrl = ""
    let capturedInit: RequestInit | undefined
    const functionsFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedInit = init
      return new Response(JSON.stringify({ result: { blocked: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const result = await executeConsoleApiCall(
      { idToken: "brain-token", firmId: "firmA" },
      {
        method: "POST",
        path: "/api/p1/committee-brain",
        body: {
          actorId: "partner_a",
          matterId: "matter-chosen",
          body: "test",
          classification: "internal",
          purpose: "ops-audit",
          partyNames: ["A"],
        },
      },
      { functionsFetchImpl: functionsFetch }
    )
    expect(result.transport).toBe("functions")
    expect(JSON.parse(String(capturedInit?.body))).toMatchObject({ matterId: "matter-chosen" })
    expect(capturedUrl).toBe(
      "http://127.0.0.1:59991/e2e-ui-001/api/platform/brain/committeeBrain"
    )
    expect(functionsFetch).toHaveBeenCalledTimes(1)
    const headers = new Headers(capturedInit?.headers)
    expect(headers.get("Authorization")).toBe("Bearer brain-token")
    expect(headers.get("X-Firm-Id")).toBe("firmA")
    expect(headers.get("Idempotency-Key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
  })

  it("keeps operator console call-site wiring for authenticated fetch", () => {
    const consoleSource = readFileSync("app/ops/operator-audit-console.tsx", "utf8")
    const liveSource = readFileSync("lib/console/live-session.ts", "utf8")
    const guard = liveSource.slice(liveSource.indexOf("export async function guardedConsoleCall"))
    expect(consoleSource).toContain("bindSecondActorApproval(options.body, undefined, options.step)")
    expect(consoleSource).toContain("return guardedConsoleCall(owner, { ...options, body },")
    expect(consoleSource).toContain("committeeBrainConsoleBody")
    expect(consoleSource).not.toContain("executeConsoleApiCall")
    expect(consoleSource).not.toMatch(/\bfetch\s*\(/)
    expect(consoleSource).toContain('path: "/api/d2/ops-reporting"')
    expect(guard).toContain("executeConsoleApiCall(")
    expect(guard).toContain("noteDispatchedCall(")
    const recordedAt = guard.indexOf("noteLandedCall(owner, op, result.status)")
    const checkedAt = guard.indexOf("assertStepStillOwnsSession(owner)", recordedAt)
    const loggedAt = guard.indexOf("onLog({", checkedAt)
    expect(recordedAt).toBeGreaterThan(0)
    expect(checkedAt).toBeGreaterThan(recordedAt)
    expect(loggedAt).toBeGreaterThan(checkedAt)
    expect(guard).toContain("idToken: current.idToken")
    expect(guard).toContain("firmId: current.firmId")
    expect(guard).not.toMatch(/\bfetch\s*\(/)
    const executeSource = readFileSync("lib/console/execute-console-api-call.ts", "utf8")
    expect(executeSource).toContain("new AbortController()")
    expect(executeSource).toContain("Console call timed out; it may already have reached the server. Check the audit log.")
  })

  it("sends the bearer through guardedConsoleCall and skips a superseded step", async () => {
    publishLiveSession({
      generation: 4,
      uid: "uid-a",
      idToken: "test-jwt-token",
      firmId: "firmA",
      consistent: true,
    })
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal("fetch", fetchImpl)
    const owner = { generation: 4, uid: "uid-a", runId: 1 }
    await guardedConsoleCall(
      owner,
      { step: "ops reporting", method: "GET", path: "/api/d2/ops-reporting", query: { limit: 1 } },
      () => undefined
    )
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers)
    expect(headers.get("Authorization")).toBe("Bearer test-jwt-token")
    expect(headers.get("X-Firm-Id")).toBe("firmA")

    publishLiveSession({
      generation: 5,
      uid: "uid-b",
      idToken: "other-token",
      firmId: "firmB",
      consistent: true,
    })
    fetchImpl.mockClear()
    await expect(
      guardedConsoleCall(
        owner,
        { step: "ops reporting", method: "GET", path: "/api/d2/ops-reporting" },
        () => undefined
      )
    ).rejects.toSatisfy(isSessionSuperseded)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("operator console path: missing Bearer yields unauthorized (FA-F02-003)", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (!headers.get("Authorization")) {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const result = await executeConsoleApiCall(
      { idToken: null, firmId: "firmA" },
      {
        method: "GET",
        path: "/api/d2/ops-reporting",
        query: { actorId: "partner_a", limit: 1 },
      },
      { fetchImpl }
    )
    expect(result.status).toBe(401)
    expect(result.ok).toBe(false)
    expect(fetchImpl).toHaveBeenCalled()
  })

  it("aborts a console call that does not return", async () => {
    let signal: AbortSignal | undefined
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        const abort = init?.signal
        if (!abort) return
        abort.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        })
      })
    })
    await expect(
      executeConsoleApiCall(
        { idToken: "test-jwt-token", firmId: "firmA" },
        { method: "GET", path: "/api/d2/ops-reporting" },
        { fetchImpl, timeoutMs: 30 }
      )
    ).rejects.toThrow("Console call timed out; it may already have reached the server. Check the audit log.")
    expect(signal?.aborted).toBe(true)
  }, 1_000)

  it("rejects invalid committee-brain payloads without calling Next fetch", async () => {
    const nextFetch = vi.fn(async () => new Response("{}", { status: 200 }))
    const result = await executeConsoleApiCall(
      { idToken: "brain-token", firmId: "firmA" },
      {
        method: "POST",
        path: "/api/p1/committee-brain",
        body: { body: 42, classification: "internal" },
      },
      { fetchImpl: nextFetch, functionsFetchImpl: vi.fn() }
    )
    expect(result.status).toBe(400)
    expect(result.transport).toBe("functions")
    expect(nextFetch).not.toHaveBeenCalled()
  })
})
