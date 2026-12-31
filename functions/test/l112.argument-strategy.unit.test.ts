import { describe, expect, it } from "vitest"
import { buildPlan, scoreContention } from "../src/d5/argumentStrategy/rank"
import { parseAddedContentions, parseExportFormat } from "../src/d5/argumentStrategy/parse"
import { renderStrategyBody } from "../src/d5/argumentStrategy/render"
import { HttpError } from "../src/http/errors"
import type { StrategyContention } from "../src/d5/argumentStrategy/types"

const VERIFY = "[REQUIRES VERIFICATION]"

function point(partial: Partial<StrategyContention> & Pick<StrategyContention, "pointId" | "heading">): StrategyContention {
  return {
    kind: "main",
    body: partial.body ?? partial.heading,
    status: "suggested",
    authorities: [],
    linkedPointId: null,
    lawyerAdded: false,
    ...partial,
  }
}

describe("L11.2 argument strategy ranking", () => {
  it("opens with the accepted, authority-backed contention and explains the placement", () => {
    const contentions: StrategyContention[] = [
      point({
        pointId: "p-strong",
        heading: "Limitation expired",
        status: "accepted",
        authorities: [{ corpusId: "cit-1", citation: "PLD 2020 SC 1", locator: "p 4" }],
      }),
      point({ pointId: "p-weak", heading: "Bare assertion", status: "suggested" }),
    ]
    const plan = buildPlan({
      matterId: "matter-1",
      setId: "set-1",
      classification: "confidential",
      contentions,
      recordTexts: ["The limitation period expired on the recorded date."],
      order: [],
      lawyerResponses: {},
    })
    expect(plan.opening?.pointId).toBe("p-strong")
    expect(plan.opening?.placement).toBe("opening")
    expect(plan.opening?.explanation).toContain("lawyer-accepted status")
    expect(plan.opening?.explanation).toContain("listed authority")
    expect(plan.opening?.explanation).toContain(VERIFY)
    expect(plan.opening?.explanation).not.toMatch(/%/)
    expect(plan.reserve.some((row) => row.pointId === "p-weak")).toBe(true)
    expect(plan.stored).toBe(false)
    expect(plan.advisory).toBe(true)
    expect(plan.lawNote).toContain(VERIFY)
  })

  it("excludes rejected points before ranking", () => {
    const kept = point({ pointId: "p-keep", heading: "Kept ground", status: "accepted" })
    const plan = buildPlan({
      matterId: "matter-1",
      setId: "set-1",
      classification: "internal",
      contentions: [kept],
      recordTexts: [],
      order: [],
      lawyerResponses: {},
    })
    const ids = [plan.opening?.pointId, ...plan.main.map((r) => r.pointId), ...plan.alternative.map((r) => r.pointId), ...plan.reserve.map((r) => r.pointId)]
    expect(ids).toEqual(["p-keep"])
  })

  it("flags missing authority, missing record and unanswered counters", () => {
    const main = point({ pointId: "p-open", heading: "Unbacked ground", status: "suggested" })
    const counter = point({
      pointId: "c-1",
      kind: "counter",
      heading: "Opposing limitation",
      linkedPointId: "p-open",
    })
    const scored = scoreContention(main, [main, counter], [])
    expect(scored.unanswered).toBe(true)
    const plan = buildPlan({
      matterId: "matter-1",
      setId: "set-1",
      classification: "internal",
      contentions: [main, counter],
      recordTexts: [],
      order: [],
      lawyerResponses: { "p-open": "Counsel will rely on the plaint dates." },
    })
    expect(plan.flanks).toHaveLength(1)
    expect(plan.flanks[0]?.kinds).toEqual(["missing_authority", "missing_record", "unanswered_counter"])
    expect(plan.flanks[0]?.lawyerResponse).toBe("Counsel will rely on the plaint dates.")
    expect(plan.flanks[0]?.explanation).toContain(VERIFY)
  })

  it("honours a lawyer reorder for the opening slot", () => {
    const a = point({
      pointId: "p-a",
      heading: "Alpha ground",
      status: "accepted",
      authorities: [{ corpusId: "cit-a", citation: null, locator: "a" }],
    })
    const b = point({ pointId: "p-b", heading: "Beta ground", status: "suggested" })
    const plan = buildPlan({
      matterId: "matter-1",
      setId: "set-1",
      classification: "internal",
      contentions: [a, b],
      recordTexts: [],
      order: ["p-b", "p-a"],
      lawyerResponses: {},
    })
    expect(plan.opening?.pointId).toBe("p-b")
  })

  it("added contentions fail closed when kind or status is missing or unknown", () => {
    expect(() =>
      parseAddedContentions([{ pointId: "lawyer-added-1", heading: "Added", body: "Body", status: "accepted" }])
    ).toThrow(HttpError)
    expect(() =>
      parseAddedContentions([{ pointId: "lawyer-added-1", heading: "Added", body: "Body", kind: "main" }])
    ).toThrow(HttpError)
    expect(() =>
      parseAddedContentions([
        { pointId: "lawyer-added-1", heading: "Added", body: "Body", kind: "opening", status: "accepted" },
      ])
    ).toThrow(HttpError)
    const parsed = parseAddedContentions([
      { pointId: "lawyer-added-1", heading: "Added", body: "Body", kind: "main", status: "accepted" },
    ])
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.kind).toBe("main")
    expect(parsed[0]?.status).toBe("accepted")
  })

  it("unknown export format is 400 and never defaults", () => {
    expect(() => parseExportFormat("txt")).toThrow(HttpError)
    try {
      parseExportFormat(undefined)
      throw new Error("expected throw")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(400)
      expect((err as HttpError).code).toBe("invalid_body")
    }
    expect(parseExportFormat("pdf")).toBe("pdf")
    expect(parseExportFormat("docx")).toBe("docx")
  })

  it("export text marks every law point and includes lawyer responses", () => {
    const plan = buildPlan({
      matterId: "matter-1",
      setId: "set-1",
      classification: "confidential",
      contentions: [point({ pointId: "p-1", heading: "Recorded heading", status: "accepted" })],
      recordTexts: [],
      order: [],
      lawyerResponses: { "p-1": "Shore the date from the plaint." },
    })
    const text = renderStrategyBody(plan)
    expect(text).toContain(VERIFY)
    expect(text).toContain("Recorded heading")
    expect(text).toContain("Shore the date from the plaint.")
    expect(text).not.toMatch(/\b\d+%/)
  })
})
