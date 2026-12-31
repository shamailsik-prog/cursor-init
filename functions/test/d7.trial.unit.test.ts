/**
 * D7 Trial Case Analyzer unit tests. Synthetic text only. No provider keys.
 */
import { describe, expect, it } from "vitest"
import { citeSource } from "../src/d7/trialAnalyzer/cite"
import { buildBriefFromSources, extractDate, isOrderLine, renderBriefBody } from "../src/d7/trialAnalyzer/extract"
import { PAGE_UNKNOWN } from "../src/d7/trialAnalyzer/types"

describe("D7 trial citations and extraction", () => {
  it("cites a confirmed page and otherwise cites the line with page unknown", () => {
    const confirmed = citeSource({
      kind: "document",
      id: "doc-1",
      title: "Plaint",
      line: 4,
      confirmedPage: 2,
    })
    expect(confirmed.citation).toBe("Plaint (document doc-1, page 2)")
    expect(confirmed.pageUnknown).toBe(false)
    expect(confirmed.page).toBe(2)

    const unknown = citeSource({
      kind: "draft",
      id: "draft-1",
      title: "Written statement",
      line: 7,
      confirmedPage: null,
    })
    expect(unknown.citation).toBe(`Written statement (draft draft-1, line 7, ${PAGE_UNKNOWN})`)
    expect(unknown.pageUnknown).toBe(true)
    expect(unknown.page).toBeNull()
  })

  it("extracts ISO, DMY and named dates and leaves undated lines undated", () => {
    expect(extractDate("Filed on 2024-03-12 at the registry.")).toBe("2024-03-12")
    expect(extractDate("Notice dated 05/04/2023.")).toBe("2023-04-05")
    expect(extractDate("Order of 9 March 2022.")).toBe("2022-03-09")
    expect(extractDate("The parties exchanged notices.")).toBeNull()
    expect(extractDate("Filed on 2024-02-31.")).toBeNull()
    expect(extractDate("Notice dated 31/02/2024.")).toBeNull()
    expect(extractDate("Order of 31 February 2024.")).toBeNull()
    expect(isOrderLine("The petition is adjourned to the next date.")).toBe(true)
    expect(isOrderLine("The plaintiff filed a plaint.")).toBe(false)
  })

  it("builds a grounded seven-part overview, keeps undated items separate, and lists unread sources", () => {
    const built = buildBriefFromSources(
      [
        {
          kind: "document",
          id: "doc-plaint",
          title: "Synthetic plaint",
          confirmedPage: 1,
          text: [
            "The plaintiff filed the plaint on 2024-01-10.",
            "The defendant admitted the agreement.",
            "The court ordered notice on 2024-02-01.",
            "Limitation is disputed.",
          ].join("\n"),
        },
        {
          kind: "draft",
          id: "draft-note",
          title: "Undated note",
          confirmedPage: null,
          text: "The parties exchanged correspondence without a date.",
        },
      ],
      [{ kind: "document", id: "doc-scan", title: "Scan", reason: "unreadable or image-only; contents not invented" }]
    )

    expect(built.chronology.map((row) => row.date)).toEqual(["2024-01-10", "2024-02-01"])
    expect(built.chronology[0]?.sourceRef.citation).toBe("Synthetic plaint (document doc-plaint, page 1)")
    expect(built.undated).toHaveLength(1)
    expect(built.undated[0]?.sourceRef.citation).toBe(`Undated note (draft draft-note, line 1, ${PAGE_UNKNOWN})`)
    expect(built.orders).toHaveLength(1)
    expect(built.orders[0]?.effect).toContain("ordered notice")
    expect(built.unread).toEqual([
      { kind: "document", id: "doc-scan", title: "Scan", reason: "unreadable or image-only; contents not invented" },
    ])
    expect(built.overview.caseOverview).toContain("Synthetic plaint (document doc-plaint, page 1)")
    expect(built.overview.originOfControversy).toContain("2024-01-10")
    expect(built.overview.chronologicalNarrative).toContain("2024-02-01")
    expect(built.overview.currentStage).toContain("ordered notice")
    expect(built.overview.strongPoints[0]?.lawyerInput).toBe(true)
    expect(built.overview.weakPoints[0]?.lawyerInput).toBe(true)
    expect(built.overview.assessmentAndNextSteps).toContain("No confidence percentage")
    expect(JSON.stringify(built)).not.toMatch(/\d+%/)

    const body = renderBriefBody({
      matterId: "matter-1",
      classification: "confidential",
      status: "fresh",
      ...built,
    })
    expect(body).toContain("1. Case overview")
    expect(body).toContain("7. Assessment and next steps")
    expect(body).toContain("page unknown")
  })

  it("cites a lawyer transcription as a transcription", () => {
    const cited = citeSource({
      kind: "document",
      id: "doc-scan",
      title: "Image scan",
      line: 1,
      confirmedPage: null,
      citedAs: "transcription",
    })
    expect(cited.citation).toBe(`Image scan (transcription doc-scan, line 1, ${PAGE_UNKNOWN})`)
    expect(cited.citedAs).toBe("transcription")
    expect(cited.citation).not.toContain("(document ")
  })

  it("marks fabricated law citations in the brief and in the export body", () => {
    const built = buildBriefFromSources(
      [
        {
          kind: "document",
          id: "doc-law",
          title: "Synthetic note",
          confirmedPage: 1,
          text: "The court followed 2099 SCMR 9997 on 2024-01-10.\nThe petition relied on PLD 2099 SC 7777 on 2024-02-01.",
        },
      ],
      []
    )
    const json = JSON.stringify(built)
    expect(json).toContain("2099 SCMR 9997")
    expect(json).toContain("PLD 2099 SC 7777")
    expect(built.chronology[0]?.event).toContain("[REQUIRES VERIFICATION]")
    expect(built.chronology[0]?.verificationStatus).toBe("UNVERIFIED")
    expect(built.chronology[1]?.event).toContain("PLD 2099 SC 7777")
    expect(built.chronology[1]?.event).toContain("[REQUIRES VERIFICATION]")
    expect(built.chronology[1]?.verificationStatus).toBe("UNVERIFIED")
    const body = renderBriefBody({
      matterId: "matter-1",
      classification: "confidential",
      status: "fresh",
      ...built,
    })
    expect(body).toContain("2099 SCMR 9997")
    expect(body).toContain("[REQUIRES VERIFICATION]")
    expect(body).toContain("PLD 2099 SC 7777")
  })
})
