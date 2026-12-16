import { describe, expect, it } from "vitest"
import { decide, isTemplateAction, TEMPLATE_ACTIONS, type DecisionCaller } from "@/platform/p5/permissionDecision"

const caller = (role: string): DecisionCaller => ({ role, firmId: "f1", clearanceLevel: "privileged-restricted" })
describe("template.manage (Module 30)", () => {
  it("exports template.manage as a firm-level partner-only action", () => {
    expect([...TEMPLATE_ACTIONS]).toEqual(["template.manage"])
    expect(isTemplateAction("template.manage")).toBe(true)
    expect(isTemplateAction("doctype.read")).toBe(false)
  })

  it("allows a partner and refuses other roles with 403 reasons", () => {
    expect(decide(caller("partner"), "template.manage", undefined, false)).toEqual({ allow: true, reason: "ok" })
    expect(decide(caller("associate"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "role-not-permitted" })
    expect(decide(caller("clerk"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "role-not-permitted" })
    expect(decide(caller("intern"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "intern-channel-denied" })
    expect(decide(caller("client"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "client-denied" })
    expect(decide(caller("accounts"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "accounts-register-only" })
  })

  it("is firm-level: a named matter does not change the partner allow", () => {
    const matter = { firmId: "f1", classification: "internal" }
    expect(decide(caller("partner"), "template.manage", matter, false)).toEqual({ allow: true, reason: "ok" })
    expect(decide(caller("clerk"), "template.manage", matter, true)).toEqual({ allow: false, reason: "role-not-permitted" })
  })

  it("a client or an own_matters scope is denied; accounts stay accounts-register-only", () => {
    expect(decide(caller("partner"), "template.manage", undefined, false, { scope: "own_matters" })).toEqual({
      allow: false,
      reason: "client-denied",
    })
    expect(decide(caller("client"), "template.manage", undefined, false)).toEqual({ allow: false, reason: "client-denied" })
    expect(decide(caller("accounts"), "template.manage", undefined, false)).toEqual({
      allow: false,
      reason: "accounts-register-only",
    })
  })

  it("no caller is no-user", () => {
    expect(decide(null, "template.manage", undefined, false)).toEqual({ allow: false, reason: "no-user" })
  })
})
