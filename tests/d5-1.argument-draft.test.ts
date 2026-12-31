import { describe, expect, it } from "vitest"
import {
  assertGroundedArgumentPoints,
  buildMainPoints,
  enforceGroundedArgumentPoints,
  exportArgumentDocument,
  noteGroundingContextFromCitations,
  validateGroundedArgumentPoints,
  type ArgumentPoint,
} from "@/services/d5-1/argumentDraft"

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111"
const SECRET_ID = "22222222-2222-4222-8222-222222222222"

describe("argumentDraft", () => {
  it("marks missing ratio as REQUIRES VERIFICATION and flags treatment alerts", () => {
    const points = buildMainPoints("Whether bail should grant?", [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 1",
        locator: "p.12",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Bail is discretionary where flight risk is low.",
      },
      {
        corpusId: SECRET_ID,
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
    validateGroundedArgumentPoints(points, new Set([PUBLIC_ID, SECRET_ID]), new Set(["2099 SCMR 1", "2099 SCMR 2", "p.12", "headnote"]))
  })

  it("mutant D19-1 guard: unanchored reporter in body throws", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2099 PLD SC 9999 (totally fabricated authority not on the note)",
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/grounding/)
  })

  it("mutant D19-2 guard: fabricated corpus id on authority throws", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Ground.",
      statutoryBasis: null,
      authorities: [
        {
          corpusId: SECRET_ID,
          citation: "2099 SCMR 2",
          locator: "p.2",
          treatment: "VERIFIED",
          treatmentAlert: false,
        },
      ],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/fabricated/)
  })

  it("mutant D19-3 guard: export includes non-rejected sections", () => {
    const points = buildMainPoints("Prop", [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 1",
        locator: "p.1",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Ratio.",
      },
    ])
    const exported = exportArgumentDocument("Prop", points)
    expect(exported.text).toContain("main")
    expect(exported.text).toContain("Ground 1")
  })

  it("mutant D19-4 guard: assertGrounded rejects authority not on note", () => {
    const points = buildMainPoints("Prop", [
      {
        corpusId: SECRET_ID,
        citation: "2099 SCMR 2",
        locator: "p.2",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Ratio.",
      },
    ])
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    expect(() => assertGroundedArgumentPoints(points, ctx)).toThrow(/grounding/)
  })

  it("mutant D19-5 guard: body reporter cite requires authority or VERIFICATION tag", () => {
    const ctx = noteGroundingContextFromCitations([])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2099 PLD SC 1 the court held bail is discretionary.",
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/grounding/)
  })
})