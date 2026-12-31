import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { membershipIsActive } from "../src/p5/permission"

describe("membershipIsActive product rule", () => {
  it("treats a missing active field as active", () => {
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u" })).toBe(true)
  })

  it("treats active:true as active", () => {
    expect(membershipIsActive({ active: true })).toBe(true)
  })

  it.each([false, "yes", null, "true", 1, "false", 0])("denies when active is present and !== true (%j)", (active) => {
    expect(membershipIsActive({ active })).toBe(false)
  })

  it("denies a missing row", () => {
    expect(membershipIsActive(undefined)).toBe(false)
    expect(membershipIsActive(null)).toBe(false)
  })
})

describe("shared membership and replay guards stay in source", () => {
  const permission = readFileSync(path.resolve(__dirname, "../src/p5/permission.ts"), "utf8")
  const idempotency = readFileSync(path.resolve(__dirname, "../src/http/idempotency.ts"), "utf8")

  it("checkPermission reads membership active through membershipIsActive", () => {
    expect(permission).toContain("isMember = memberSnap.exists && membershipIsActive(memberSnap.data())")
  })

  it("replayAccess refuses a membership row whose active field is not true", () => {
    expect(idempotency).toContain("if (!membershipIsActive(member.data())) return \"not_found\"")
  })

  it("replay re-runs the route permission check for the current caller", () => {
    expect(idempotency).toContain("await replayRoleStillGrants(scope, claim.response)")
    expect(idempotency).toContain("const decision = await checkPermission(caller, action, matterId)")
  })
})
