import { describe, expect, it } from "vitest"
import { getClauseType, SYNTHETIC_SAMPLE_BANNER } from "../src/d4/contractMaker/clauseLibrary"
import { renderTemplate } from "../src/d4/templatesEngine/render"
import {
  AGREEMENT_TYPES,
  SCHEDULE_TEMPLATES,
  gapPlaceholder,
  getAgreementType,
  isAgreementTypeId,
} from "../src/d4/corporateAgreements/catalogue"
import { detectGaps, resolveClauseTypeIds, resolveScheduleIds, variablesForRender } from "../src/d4/corporateAgreements/gaps"
import { appendBriefRecord, joinAgreement, renderSchedules } from "../src/d4/corporateAgreements/assemble"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const LAW =
  /Companies Act 2017|Contract Act 1872|Stamp Act 1899|Arbitration Act 1940|SECP rules|SECP filing|SECP approval|SECP/

describe("L12.1 agreement type catalogue", () => {
  it("covers the nine corporate types and maps each onto an existing Module 25 contract type", () => {
    expect(AGREEMENT_TYPES.map((t) => t.id).sort()).toEqual(
      ["distribution", "employment", "jv", "lease", "loan_facility", "nda", "services_msa", "sha", "spa"].sort()
    )
    for (const type of AGREEMENT_TYPES) {
      expect(isAgreementTypeId(type.id)).toBe(true)
      expect(type.requiredClauseTypeIds.length).toBeGreaterThan(4)
      expect(type.contractTypeId.length).toBeGreaterThan(2)
      expect(getAgreementType(type.id)?.contractTypeId).toBe(type.contractTypeId)
    }
  })

  it("pins the governing-law and Stamp Act 1899 [REQUIRES VERIFICATION] tags on seed text", () => {
    const governing = getClauseType("governing_law")
    expect(governing?.syntheticBody).toContain("This Agreement is governed by the laws of Pakistan [REQUIRES VERIFICATION]")
    expect(governing?.syntheticBody).toContain("Contract Act 1872 [REQUIRES VERIFICATION]")
    const stamp = getClauseType("stamp_duty")
    expect(stamp?.syntheticBody).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")
    const shares = SCHEDULE_TEMPLATES.find((s) => s.id === "shares")
    expect(shares?.syntheticBody).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")
  })

  it("labels every schedule seed as a synthetic sample and marks Pakistani-law references", () => {
    for (const schedule of SCHEDULE_TEMPLATES) {
      expect(schedule.syntheticBody.startsWith(SYNTHETIC_SAMPLE_BANNER)).toBe(true)
      const hits = schedule.syntheticBody.match(LAW)
      if (hits) {
        const markers = schedule.syntheticBody.split("[REQUIRES VERIFICATION]").length - 1
        expect(markers, schedule.id).toBeGreaterThanOrEqual(hits.length)
      }
      const values: Record<string, string> = { partyA: "A Co", partyB: "B Co", effectiveDate: "1 January 2026" }
      for (const v of schedule.variables) {
        if (v.required && values[v.name] === undefined) values[v.name] = `recorded-${v.name}`
      }
      const rendered = renderTemplate(schedule.syntheticBody, schedule.variables, values)
      expect(rendered.ok, `${schedule.id} ${!rendered.ok ? rendered.error.detail : ""}`).toBe(true)
    }
  })
})

describe("L13.3 brief gaps", () => {
  it("marks missing parties, consideration and forum as placeholders and lists them", () => {
    const brief = { agreementTypeId: "spa" as const }
    const gaps = detectGaps(brief)
    const fields = gaps.map((g) => g.field)
    expect(fields).toContain("partyA")
    expect(fields).toContain("partyB")
    expect(fields).toContain("consideration")
    expect(fields).toContain("effectiveDate")
    expect(gaps.find((g) => g.field === "partyA")?.placeholder).toBe(gapPlaceholder("partyA"))
    const values = variablesForRender(brief, gaps)
    expect(values.partyA).toBe(gapPlaceholder("partyA"))
    expect(resolveClauseTypeIds(brief).length).toBeGreaterThan(8)
    expect(resolveScheduleIds(brief)).toEqual(getAgreementType("spa")!.defaultScheduleIds)
  })

  it("includes a conditional clause when the trigger field is present", () => {
    const without = resolveClauseTypeIds({ agreementTypeId: "jv" })
    const withTerms = resolveClauseTypeIds({ agreementTypeId: "jv", keyTerms: "lock-in of 24 months" })
    expect(without).not.toContain("non_compete")
    expect(withTerms).toContain("non_compete")
  })

  it("does not treat a court forum as an arbitration seat", () => {
    const values = variablesForRender(
      { agreementTypeId: "nda", governingCity: "Karachi", disputeForum: "Courts of Karachi" },
      []
    )
    expect(values.arbitrationSeat).toBe("Karachi")
    expect(values.disputeForum).toBe("Courts of Karachi")
  })

  it("echoes key commercial terms and brief governing law into the instrument", () => {
    const body = appendBriefRecord("BODY\n", {
      keyTerms: "Delivery within 14 days of order",
      governingLaw: "Laws of Sindh [REQUIRES VERIFICATION]",
      disputeForum: "Courts of Karachi",
    })
    expect(body).toContain("KEY COMMERCIAL TERMS (from the brief)")
    expect(body).toContain("Delivery within 14 days of order")
    expect(body).toContain("GOVERNING LAW RECORDED ON THE BRIEF")
    expect(body).toContain("Laws of Sindh [REQUIRES VERIFICATION]. Whether this displaces the governing-law clause above is for counsel. [REQUIRES VERIFICATION]")
    expect(body).toContain("DISPUTE FORUM RECORDED ON THE BRIEF")
    expect(body).toContain("Courts of Karachi. Distinct from any arbitration seat. [REQUIRES VERIFICATION]")
  })

  it("does not append brief-record tags when the brief fields are empty", () => {
    const body = appendBriefRecord("PLAIN CONTRACT BODY\n", { partyA: "A Co", governingCity: "Karachi" })
    expect(body.trim()).toBe("PLAIN CONTRACT BODY")
    expect(body).not.toContain("RECORDED ON THE BRIEF")
  })

  it("joins schedules onto the assembled body without dropping the synthetic banner", () => {
    const schedules = renderSchedules(["shares"], {
      partyA: "Alpha (Pvt) Ltd",
      partyB: "Beta Traders",
      effectiveDate: "1 January 2026",
    })
    expect(schedules).toHaveLength(1)
    const body = joinAgreement("SPA", [], schedules, "share_purchase_agreement")
    expect(body).toContain("SCHEDULES")
    expect(body).toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(body).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")
  })

  it("keeps brief-record tags after a schedule rebuild", () => {
    const schedules = renderSchedules(["shares"], {
      partyA: "Alpha (Pvt) Ltd",
      partyB: "Beta Traders",
      effectiveDate: "1 January 2026",
    })
    const body = joinAgreement("SPA", [], schedules, "share_purchase_agreement", {
      keyTerms: "Locked box at signing",
      governingLaw: "Laws of Sindh [REQUIRES VERIFICATION]",
      disputeForum: "Courts of Karachi",
    })
    expect(body.indexOf("SCHEDULES")).toBeGreaterThan(-1)
    expect(body.indexOf("KEY COMMERCIAL TERMS (from the brief)")).toBeGreaterThan(body.indexOf("SCHEDULES"))
    expect(body).toContain("GOVERNING LAW RECORDED ON THE BRIEF")
    expect(body).toContain("Laws of Sindh [REQUIRES VERIFICATION]. Whether this displaces the governing-law clause above is for counsel. [REQUIRES VERIFICATION]")
    expect(body).toContain("DISPUTE FORUM RECORDED ON THE BRIEF")
    expect(body).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")
  })

  it("drops warranty and CP gaps once those fields are filled", () => {
    const empty = detectGaps({ agreementTypeId: "spa", partyA: "A", partyB: "B", effectiveDate: "1 January 2026", consideration: "Rs 1" })
    expect(empty.map((g) => g.field)).toEqual(expect.arrayContaining(["warrantySet", "conditionsPrecedent"]))
    const filled = detectGaps({
      agreementTypeId: "spa",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      consideration: "Rs 1",
      warrantySet: "title and capacity",
      conditionsPrecedent: "SECP filing [REQUIRES VERIFICATION]",
    })
    expect(filled.map((g) => g.field)).not.toContain("warrantySet")
    expect(filled.map((g) => g.field)).not.toContain("conditionsPrecedent")
  })

  it("pins the SPA schedule allowlist so assets cannot sneak in", () => {
    const spa = getAgreementType("spa")!
    expect(spa.defaultScheduleIds).toEqual(["shares", "warranty", "conditions_precedent"])
    expect(spa.optionalScheduleIds).toEqual(["disclosure"])
    expect(resolveScheduleIds({ agreementTypeId: "spa", includeScheduleIds: ["assets", "disclosure"] })).toEqual(["disclosure"])
  })
})

describe("L12.1 does not replace Module 25/30", () => {
  it("reuses exportContract and the clause library rather than copying them", () => {
    const src = readFileSync(resolve(__dirname, "../src/d4/corporateAgreements/ops.ts"), "utf8")
    expect(src).toContain("exportContractOp.run")
    expect(src).toContain("../contractMaker/ops")
    expect(src).not.toMatch(/function buildDocx/)
    expect(src).not.toMatch(/CLAUSE_TYPES\s*=/)
  })

  it("never lowers the stored brief classification on re-assemble", () => {
    const src = readFileSync(resolve(__dirname, "../src/d4/corporateAgreements/ops.ts"), "utf8")
    const assemble = src.slice(src.indexOf("export const assembleFromBriefOp"), src.indexOf("export const configureSchedulesAndWarrantiesOp"))
    expect(assemble).toContain("storedBriefClassification")
    expect(assemble).toContain("liveBriefLabel")
    expect(assemble).toMatch(/classifyForMatter\(caller, current, requested, \[\s*\.\.\.labelsOf\(assembled\.slots\),\s*\.\.\.\(liveBriefLabel \? \[liveBriefLabel\] : \[\]\),\s*\]\)/)
  })
})
