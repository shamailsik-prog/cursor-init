import { describe, expect, it, vi } from "vitest"
import {
  assertStepStillOwnsSession,
  beginStepOwner,
  cancellationNoticeFor,
  guardedConsoleCall,
  isSessionSuperseded,
  logsAfterCancel,
  noteCancelledStep,
  noteDispatchedCall,
  publishLiveSession,
  readLiveSession,
  refreshLiveBearerIfStale,
  registerLiveBearerRefresher,
  rememberLandedCall,
  type StepOwner,
} from "@/lib/console/live-session"

function live(uid: string, generation: number, consistent = true) {
  publishLiveSession({
    generation,
    uid,
    idToken: consistent ? "token" : null,
    firmId: uid === "uid-b" ? "firm-b" : "firm-a",
    consistent,
  })
}

describe("live session ownership", () => {
  it("aborts when the generation or the uid changed", () => {
    live("uid-a", 2)
    const owner: StepOwner = { generation: 2, uid: "uid-a", runId: 1 }
    expect(() => assertStepStillOwnsSession(owner)).not.toThrow()
    live("uid-b", 3)
    expect(() => assertStepStillOwnsSession(owner)).toThrow()
    try {
      assertStepStillOwnsSession(owner)
    } catch (err) {
      expect(isSessionSuperseded(err)).toBe(true)
    }
  })

  it("aborts a same-uid refresh and a sign-out", () => {
    live("uid-a", 4)
    const owner: StepOwner = { generation: 4, uid: "uid-a", runId: 1 }
    live("uid-a", 5, false)
    expect(() => assertStepStillOwnsSession(owner)).toThrow()
    live("", 6, false)
    expect(() => assertStepStillOwnsSession(owner)).toThrow()
  })

  it("names landed ops on the user who started a cancelled step", () => {
    rememberLandedCall({
      uid: "uid-a",
      generation: 1,
      runId: 3,
      step: "Batch D: confirm engagement source action",
      status: 200,
      requestBody: { action: "confirm_engagement", actorId: "uid-a" },
    })
    rememberLandedCall({
      uid: "uid-a",
      generation: 1,
      runId: 9,
      step: "other",
      status: 201,
      requestBody: { action: "create" },
    })
    noteDispatchedCall({ uid: "uid-a", generation: 1, runId: 3 }, "record_case_number")
    const kept = noteCancelledStep(
      "uid-a",
      1,
      3,
      [
        { runId: 3, step: "Batch D: confirm engagement source action", status: 200, requestBody: { action: "confirm_engagement" } },
        { runId: 9, step: "other", status: 201, requestBody: { action: "create" } },
      ]
    )
    expect(kept.map((log) => log.runId)).toEqual([9])
    expect(cancellationNoticeFor("uid-a")).toBe(
      "Step cancelled: at least 2 calls sent: confirm_engagement 200, in flight, outcome unknown: record_case_number. The server audit log is the authoritative record."
    )
    expect(cancellationNoticeFor("uid-b")).toBeNull()
    expect(cancellationNoticeFor("")).toBeNull()
  })

  it("stamps the step with the session that is live when it starts", () => {
    live("uid-a", 7)
    const slot = { current: { generation: 0, uid: "", runId: 0 } }
    const runId = beginStepOwner(slot)
    expect(runId).toBe(1)
    expect(slot.current).toEqual({ generation: 7, uid: "uid-a", runId: 1 })
  })

  it("names a call that was still in flight when the session changed", async () => {
    live("uid-a", 1)
    const slot = { current: { generation: 0, uid: "", runId: 0 } }
    const runId = beginStepOwner(slot)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await gate
        return new Response("{}", { status: 200 })
      })
    )
    const pending = guardedConsoleCall(
      slot.current,
      {
        step: "Record case number",
        method: "POST",
        path: "/api/d1/matters",
        body: { action: "record_case_number", actorId: "uid-a" },
      },
      () => {
        throw new Error("logged after the session changed")
      }
    )
    live("", 2, false)
    release()
    await expect(pending).rejects.toSatisfy(isSessionSuperseded)
    noteCancelledStep(slot.current.uid, slot.current.generation, runId, [])
    const notice = cancellationNoticeFor("uid-a") ?? ""
    expect(notice).toContain("at least 1 calls sent")
    expect(notice).toContain("record_case_number 200")
    expect(notice).not.toContain("in flight, outcome unknown: record_case_number")
    expect(notice).toContain("The server audit log is the authoritative record.")
    vi.unstubAllGlobals()
  })

  it("names a call that never returns as in flight with an unknown outcome", async () => {
    live("uid-a", 8)
    const slot = { current: { generation: 0, uid: "", runId: 0 } }
    const runId = beginStepOwner(slot)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await gate
        throw new Error("socket closed")
      })
    )
    const pending = guardedConsoleCall(
      slot.current,
      {
        step: "Record case number",
        method: "POST",
        path: "/api/d1/matters",
        body: { action: "record_case_number" },
      },
      () => {
        throw new Error("logged without a response")
      }
    )
    live("", 9, false)
    release()
    await expect(pending).rejects.toSatisfy(isSessionSuperseded)
    noteCancelledStep(slot.current.uid, slot.current.generation, runId, [])
    const notice = cancellationNoticeFor("uid-a") ?? ""
    expect(notice).toContain("in flight, outcome unknown: record_case_number")
    expect(notice).not.toContain("record_case_number 200")
    vi.unstubAllGlobals()
  })

  it("continues the step when the same user signs in again", async () => {
    live("uid-a", 4)
    const slot = { current: { generation: 0, uid: "", runId: 0 } }
    beginStepOwner(slot)
    // A same-uid re-sign-in does not publish a new generation while the step
    // is busy, so the step keeps sending as that user.
    live("uid-a", 4)
    const logged: Array<number | string> = []
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })))
    await guardedConsoleCall(
      slot.current,
      {
        step: "Confirm engagement",
        method: "POST",
        path: "/api/d1/matters",
        body: { action: "confirm_engagement" },
      },
      (log) => logged.push(log.status)
    )
    expect(logged).toEqual([200])
    expect(cancellationNoticeFor("uid-a")).toBeNull()
    vi.unstubAllGlobals()
  })

  it("does not put B's op on A's notice when a remount restarts the run id", () => {
    live("uid-a", 11)
    const slotA = { current: { generation: 0, uid: "", runId: 0 } }
    const runA = beginStepOwner(slotA)
    rememberLandedCall({
      uid: slotA.current.uid,
      generation: slotA.current.generation,
      runId: runA,
      step: "record",
      status: 200,
      requestBody: { action: "record_case_number" },
    })
    live("uid-b", 12)
    const slotB = { current: { generation: 0, uid: "", runId: 0 } }
    const runB = beginStepOwner(slotB)
    rememberLandedCall({
      uid: slotB.current.uid,
      generation: slotB.current.generation,
      runId: runB,
      step: "private",
      status: 200,
      requestBody: { action: "B_PRIVATE_ACTION" },
    })
    noteCancelledStep(slotA.current.uid, slotA.current.generation, runA, [])
    const notice = cancellationNoticeFor("uid-a") ?? ""
    expect(notice).not.toContain("B_PRIVATE_ACTION")
    expect(notice).toContain("record_case_number")
    expect(notice).toContain("at least")
  })

  it("C3 a shared run id does not attach the other user's op", () => {
    noteDispatchedCall({ uid: "uid-a", generation: 1, runId: 4 }, "record_case_number")
    noteDispatchedCall({ uid: "uid-b", generation: 1, runId: 4 }, "B_PRIVATE_ACTION")
    noteCancelledStep("uid-a", 1, 4, [])
    const notice = cancellationNoticeFor("uid-a") ?? ""
    expect(notice).toContain("record_case_number")
    expect(notice).not.toContain("B_PRIVATE_ACTION")
    expect(cancellationNoticeFor("uid-b")).toBeNull()
  })

  it("logs an unknown outcome when a call times out and the session is unchanged", async () => {
    live("uid-a", 6)
    const slot = { current: { generation: 0, uid: "", runId: 0 } }
    beginStepOwner(slot)
    const logs: Array<{ status: number | string; responseBody: unknown }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
          })
        })
      })
    )
    const pending = guardedConsoleCall(
      slot.current,
      {
        step: "Confirm engagement",
        method: "POST",
        path: "/api/d1/matters",
        body: { action: "confirm_engagement" },
        timeoutMs: 30,
      },
      (log) => logs.push({ status: log.status, responseBody: log.responseBody })
    )
    await expect(pending).rejects.toThrow(
      "Console call timed out; it may already have reached the server. Check the audit log."
    )
    expect(logs).toEqual([
      {
        status: "outcome unknown (timeout)",
        responseBody: "confirm_engagement: outcome unknown (timeout)",
      },
    ])
    vi.unstubAllGlobals()
  })

  it("drops only the cancelled uid when two logs share a run id", () => {
    const kept = logsAfterCancel(
      [
        { runId: 4, uid: "uid-a", generation: 1, step: "A" },
        { runId: 4, uid: "uid-b", generation: 1, step: "B" },
      ],
      { uid: "uid-a", generation: 1, runId: 4 }
    )
    expect(kept.map((log) => log.uid)).toEqual(["uid-b"])
  })

  it("does not publish a refreshed bearer when the generation changed during refresh", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60
    const stale = `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`
    publishLiveSession({ generation: 1, uid: "uid-a", idToken: stale, firmId: "firm-a", consistent: true })
    registerLiveBearerRefresher(async () => {
      publishLiveSession({ generation: 2, uid: "uid-a", idToken: stale, firmId: "firm-a", consistent: true })
      return "refreshed-token"
    })
    await refreshLiveBearerIfStale()
    expect(readLiveSession().generation).toBe(2)
    expect(readLiveSession().idToken).toBe(stale)
    registerLiveBearerRefresher(null)
  })
})
