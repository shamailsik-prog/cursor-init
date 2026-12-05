import { describe, expect, it } from "vitest"
import { resolveActingFirm } from "@/lib/console/acting-identity"

describe("resolveActingFirm", () => {
  it("uses a non-empty firmId claim", () => {
    expect(resolveActingFirm({ claims: { firmId: " e2eops ", role: "partner" } })).toEqual({
      firmId: "e2eops",
      source: "claims",
    })
  })

  it("keeps the claim when tenancy memberships name a different firm", () => {
    expect(
      resolveActingFirm({
        claims: { firmId: "e2eops" },
        tenancy: { view: "memberships", items: [{ firmId: "other", userId: "u1" }] },
      }).firmId
    ).toBe("e2eops")
  })

  it("reads the tenancy session firm when the claim is blank", () => {
    expect(
      resolveActingFirm({
        claims: { firmId: "  " },
        tenancy: { view: "session", session: { firmId: "e2eops" } },
      })
    ).toEqual({ firmId: "e2eops", source: "memberships" })
  })

  it("reads one firm from membership items when claims have no firm", () => {
    expect(
      resolveActingFirm({
        claims: {},
        tenancy: { view: "memberships", items: [{ firmId: "e2eops", userId: "u1", matterId: "m1" }] },
      })
    ).toEqual({ firmId: "e2eops", source: "memberships" })
  })

  it("returns none when memberships disagree and there is no claim", () => {
    expect(
      resolveActingFirm({
        claims: {},
        tenancy: { view: "memberships", items: [{ firmId: "e2eops" }, { firmId: "other" }] },
      })
    ).toEqual({ firmId: null, source: "none" })
  })

  it("returns none when neither source has a firm", () => {
    expect(resolveActingFirm({ claims: null, tenancy: { view: "memberships", items: [] } })).toEqual({
      firmId: null,
      source: "none",
    })
  })
})
