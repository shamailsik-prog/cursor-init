import { describe, expect, it } from "vitest"
import { signInNeedsLocalApply, signInBlocksInitialLoad } from "@/lib/console/sign-in-transition"

describe("console sign-in transition", () => {
  it("applies a same-uid sign-in locally because Firebase emits no auth-state event", () => {
    expect(signInNeedsLocalApply("uid-a", "uid-a")).toBe(true)
    expect(signInBlocksInitialLoad("uid-a")).toBe(false)
  })

  it("leaves a different uid to the auth-state listener and keeps the current session mounted", () => {
    expect(signInNeedsLocalApply("uid-a", "uid-b")).toBe(false)
    expect(signInBlocksInitialLoad("uid-a")).toBe(false)
  })

  it("blocks the shell on the first sign-in and lets the listener apply it", () => {
    expect(signInNeedsLocalApply(null, "uid-a")).toBe(false)
    expect(signInBlocksInitialLoad(null)).toBe(true)
  })
})
