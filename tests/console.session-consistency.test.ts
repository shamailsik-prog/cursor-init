import { describe, expect, it } from "vitest"
import {
  idTokenUid,
  sessionIsConsistent,
  shouldCommitSession,
} from "@/lib/console/session-consistency"

function tokenFor(uid: string): string {
  const payload = Buffer.from(JSON.stringify({ user_id: uid, sub: uid })).toString("base64url")
  return `header.${payload}.sig`
}

describe("session consistency", () => {
  it("reads the uid from a bearer", () => {
    expect(idTokenUid(tokenFor("uid-a"))).toBe("uid-a")
    expect(idTokenUid("not-a-jwt")).toBeNull()
  })

  it("is consistent only when the shown uid is the bearer uid", () => {
    expect(sessionIsConsistent("uid-a", tokenFor("uid-a"))).toBe(true)
    expect(sessionIsConsistent("uid-b", tokenFor("uid-a"))).toBe(false)
    expect(sessionIsConsistent("uid-a", null)).toBe(false)
    expect(sessionIsConsistent(null, tokenFor("uid-a"))).toBe(false)
  })

  it("drops a refresh that lost the race, including A to B to A", () => {
    expect(
      shouldCommitSession({
        generation: 2,
        currentGeneration: 3,
        currentUid: "uid-a",
        resultUid: "uid-b",
      })
    ).toBe(false)
    expect(
      shouldCommitSession({
        generation: 3,
        currentGeneration: 3,
        currentUid: "uid-a",
        resultUid: "uid-a",
      })
    ).toBe(true)
    expect(
      shouldCommitSession({
        generation: 3,
        currentGeneration: 3,
        currentUid: "uid-a",
        resultUid: "uid-b",
      })
    ).toBe(false)
  })
})
