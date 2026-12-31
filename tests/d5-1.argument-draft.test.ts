import { describe, expect, it } from "vitest"
import {
  assertGroundedArgumentPoints,
  buildMainPoints,
  enforceGroundedArgumentPoints,
  exportArgumentDocument,
  mergePoints,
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

  it("mutant D19-5 guard: anchored reporter in body without authorities throws", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2024 SCMR 100", locator: "para 1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2024 SCMR 100 the court held bail is discretionary.",
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/without authorities/)
  })

  it("mutant D19-1 guard: anchored SCMR in body is not treated as unanchored (D19-5 applies separately)", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2024 SCMR 100", locator: "para 1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2024 SCMR 100 the court held bail is discretionary.",
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    let message = ""
    try {
      enforceGroundedArgumentPoints([point], ctx)
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }
    expect(message).toMatch(/without authorities/)
    expect(message).not.toMatch(/unanchored/)
  })

  it("grounding: exact page keys — 2099 SCMR 44010 does not piggyback 2099 SCMR 4401", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2099 SCMR 44010 the appellants must show flight risk.",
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

  it("mutant R19-M25 guard: export omits rejected points", () => {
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
    const rejected: ArgumentPoint = { ...points[0]!, pointId: "rej", status: "rejected" }
    const merged = mergePoints(points, [rejected])
    const exported = exportArgumentDocument("Prop", merged)
    expect(exported.text).not.toContain("rej")
    expect(exported.text).toContain("Ground 1")
  })

  it("mutant R19-M26 guard: empty citations still yields a verification placeholder main point", () => {
    const points = buildMainPoints("Empty?", [])
    expect(points).toHaveLength(1)
    expect(points[0]!.requiresVerification).toBe(true)
    expect(points[0]!.body).toContain("[REQUIRES VERIFICATION]")
  })

  it("mutant R19-M27 guard: mergePoints does not duplicate point ids", () => {
    const base = buildMainPoints("Prop", [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 1",
        locator: "p.1",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Ratio.",
      },
    ])
    const dup = { ...base[0]! }
    const merged = mergePoints(base, [dup])
    expect(merged.filter((p) => p.pointId === base[0]!.pointId)).toHaveLength(1)
  })

  it("mutant R19-M28 guard: OVERRULED treatment forces verification prose", () => {
    const points = buildMainPoints("Prop", [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 1",
        locator: "p.1",
        treatment: "OVERRULED",
        treatmentAlert: false,
        ratioLine: "Old ratio.",
      },
    ])
    expect(points[0]!.requiresVerification).toBe(true)
    expect(points[0]!.body).toContain("[REQUIRES VERIFICATION]")
  })

  it("mutant R19-M33 guard: locators stay out of citation anchor keys", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2024 SCMR 100", locator: "p.12" }])
    expect(ctx.locatorLabels.has("p.12")).toBe(true)
    expect(ctx.citationAnchors.has("p.12")).toBe(false)
    expect(ctx.citationAnchors.has("2024 SCMR 100")).toBe(true)
  })

  it("grounding: Arabic-Indic year digits fold to the anchored SCMR key", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2024 SCMR 100", locator: "p.1" }])
    const authority = {
      corpusId: PUBLIC_ID,
      citation: "2024 SCMR 100",
      locator: "p.1",
      treatment: "VERIFIED" as const,
      treatmentAlert: false,
    }
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per ۲۰۲۴ SCMR 100 bail is discretionary.",
      statutoryBasis: null,
      authorities: [authority],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).not.toThrow()
  })

  it("grounding: scans heading and statutoryBasis for reporter tokens", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "Per 2099 PLD SC 12 anchor breach",
      body: "Safe body.",
      statutoryBasis: "See also 2099 SCMR 2 (not on note).",
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 1",
          locator: "p.1",
          treatment: "VERIFIED",
          treatmentAlert: false,
        },
      ],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/grounding/)
  })
})