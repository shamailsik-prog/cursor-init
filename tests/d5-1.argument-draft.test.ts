import { describe, expect, it } from "vitest"
import { buildMainPoints, exportArgumentDocument, validateGroundedArgumentPoints } from "@/services/d5-1/argumentDraft"

describe("argumentDraft", () => {
  it("marks missing ratio as REQUIRES VERIFICATION and flags treatment alerts", () => {
    const points = buildMainPoints("Whether bail should grant?", [
      {
        corpusId: "11111111-1111-4111-8111-111111111111",
        citation: "2099 SCMR 1",
        locator: "p.12",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Bail is discretionary where flight risk is low.",
      },
      {
        corpusId: "22222222-2222-4222-8222-222222222222",
        citation: "2099 SCMR 2",
        locator: "headnote",
        treatment: "OVERRULED",
        treatmentAlert: true,
        ratioLine: null,
      },
    ])
    expect(points).toHaveLength(2)
    expect(points[0]!.requiresVerification).toBe(false)
    expect(points[0]!.body).toContain("2099 SCMR 1")
    expect(points[1]!.requiresVerification).toBe(true)
    expect(points[1]!.body).toContain("[REQUIRES VERIFICATION]")
    const exported = exportArgumentDocument("Whether bail should grant?", points)
    expect(exported.format).toBe("markdown")
    expect(exported.text).toContain("Ground 1")
    validateGroundedArgumentPoints(points, new Set(["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]), new Set(["2099 SCMR 1", "2099 SCMR 2"]))
  })
})