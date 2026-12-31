import { describe, expect, it } from "vitest"
import {
  assertGroundedArgumentPoints,
  buildMainPoints,
  enforceGroundedArgumentPoints,
  exportArgumentDocument,
  mergePoints,
  noteGroundingContextFromCitations,
  softenPointsForRead,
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

  it("mutant R19-M26 guard: missing locator on authority throws", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2099 SCMR 1 the court held.",
      statutoryBasis: null,
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 1",
          locator: "   ",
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
    let message = ""
    try {
      enforceGroundedArgumentPoints([point], ctx)
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }
    expect(message).toMatch(/missing locator/)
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

  it("grounding: VERIFY marker in one sentence does not skip a later reporter token", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Per 2099 PLD 7777 [REQUIRES VERIFICATION]. Also per 2099 SCMR 9996 the court held.",
      statutoryBasis: null,
      authorities: [],
      anticipatedJudicialResponse: null,
      status: "suggested",
      requiresVerification: false,
      linkedPointId: null,
    }
    expect(() => enforceGroundedArgumentPoints([point], ctx)).toThrow(/grounding/)
  })

  it.each([
    ["Bail per 2099 Scmr 4401"],
    ["Bail per 2099  scmr  4401"],
    ["Bail per SCMR 2099 4401"],
  ])("grounding: main generate tolerates proposition cite variant (%s)", (proposition) => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }], {
      proposition,
    })
    const points = buildMainPoints(proposition, [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 4401",
        locator: "p.1",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Bail is discretionary.",
      },
    ])
    expect(() => enforceGroundedArgumentPoints(points, ctx)).not.toThrow()
    expect(points[0]!.body).toContain("«")
  })

  it.each([
    ["Bail per 2099 SCMR 9997"],
    ["Bail per 2099 SCMR 4401 and 2099 SCMR 9997"],
    ["Bail per 2099 SCMR 44010"],
    ["Bail per 2099 SCMR 440"],
    ["Bail per PLD 2099 SC 7777"],
    ["Bail per SCMR 2099 9997"],
  ])("grounding: ungrounded proposition cite is rejected (%s)", (proposition) => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }], {
      proposition,
    })
    const points = buildMainPoints("Whether bail?", [
      {
        corpusId: PUBLIC_ID,
        citation: "2099 SCMR 4401",
        locator: "p.1",
        treatment: "VERIFIED",
        treatmentAlert: false,
        ratioLine: "Bail is discretionary.",
      },
    ])
    expect(() => enforceGroundedArgumentPoints(points, ctx)).toThrow(/grounding/)
  })

  it("mutant R19-M40prop guard: proposition corpus check cannot be skipped", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }], {
      proposition: "Bail per 2099 SCMR 9997",
    })
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Ground only.",
      statutoryBasis: null,
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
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

  it("grounding: soften marks body quoting an ungrounded proposition on read", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }], {
      proposition: "Bail per 2099 SCMR 9997",
    })
    const badProp = "Bail per 2099 SCMR 9997"
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: `On («${badProp}»), verify.`,
      statutoryBasis: null,
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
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
    const softened = softenPointsForRead([point], ctx)[0]!
    expect(softened.body).toContain("[REQUIRES VERIFICATION]")
    expect(softened.requiresVerification).toBe(true)
  })

  it("grounding: proposition citation does not duplicate as UNRECOGNISED", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 4401", locator: "p.1" }], {
      proposition: "Bail per 2099 SCMR 4401",
    })
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "Ground only.",
      statutoryBasis: null,
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2099 SCMR 4401",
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
    expect(() => enforceGroundedArgumentPoints([point], ctx)).not.toThrow()
  })

  it("grounding: duplicate recognised cite plus trailing PLD token is rejected (exact dedupe only)", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2024 SCMR 100", locator: "para 1" }])
    const point: ArgumentPoint = {
      pointId: "p1",
      kind: "main",
      heading: "H",
      body: "See 2024 SCMR 100 and 2024 SCMR 100 2099 PLD.",
      statutoryBasis: null,
      authorities: [
        {
          corpusId: PUBLIC_ID,
          citation: "2024 SCMR 100",
          locator: "para 1",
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

  it("read path: non-normalisable authority citation is UNVERIFIED with requiresVerification", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const samples = ["2099 PLD 7777", "2099 PLD SC 9999", "Totally fabricated authority"] as const
    for (const citation of samples) {
      const points = softenPointsForRead(
        [
          {
            pointId: "p1",
            kind: "main",
            heading: "H",
            body: "Body.",
            statutoryBasis: null,
            authorities: [
              {
                corpusId: PUBLIC_ID,
                citation,
                locator: "p.1",
                treatment: "VERIFIED",
                treatmentAlert: false,
              },
            ],
            anticipatedJudicialResponse: null,
            status: "suggested",
            requiresVerification: false,
            linkedPointId: null,
          },
        ],
        ctx
      )
      expect(points[0]!.authorities[0]!.treatment, citation).toBe("UNVERIFIED")
      expect(points[0]!.requiresVerification, citation).toBe(true)
    }
  })

  it("read path: soften marks fabricated authority as UNVERIFIED", () => {
    const ctx = noteGroundingContextFromCitations([{ corpusId: PUBLIC_ID, citation: "2099 SCMR 1", locator: "p.1" }])
    const points = softenPointsForRead(
      [
        {
          pointId: "p1",
          kind: "main",
          heading: "Per 2099 PLD 9999 ghost cite",
          body: "Body.",
          statutoryBasis: null,
          authorities: [
            {
              corpusId: PUBLIC_ID,
              citation: "2099 PLD 9999",
              locator: "p.9",
              treatment: "VERIFIED",
              treatmentAlert: false,
            },
          ],
          anticipatedJudicialResponse: null,
          status: "suggested",
          requiresVerification: false,
          linkedPointId: null,
        },
      ],
      ctx
    )
    expect(points[0]!.heading).toContain("[REQUIRES VERIFICATION]")
    expect(points[0]!.authorities[0]!.treatment).toBe("UNVERIFIED")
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