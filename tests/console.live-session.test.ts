import { describe, expect, it } from "vitest"
import {
  assertStepStillOwnsSession,
  beginStepOwner,
  cancellationNoticeFor,
  isSessionSuperseded,
  noteCancelledStep,
  publishLiveSession,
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
      runId: 3,
      step: "Batch D: confirm engagement source action",
      status: 200,
      requestBody: { action: "confirm_engagement", actorId: "uid-a" },
    })
    rememberLandedCall({
      runId: 9,
      step: "other",
      status: 201,
      requestBody: { action: "create" },
    })
    const kept = noteCancelledStep(
      "uid-a",
      3,
      [
        { runId: 3, step: "Batch D: confirm engagement source action", status: 200, requestBody: { action: "confirm_engagement" } },
        { runId: 9, step: "other", status: 201, requestBody: { action: "create" } },
      ]
    )
    expect(kept.map((log) => log.runId)).toEqual([9])
    expect(cancellationNoticeFor("uid-a")).toBe("Step cancelled: 1 calls already sent: confirm_engagement 200")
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
})
