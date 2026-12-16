import { inflateRawSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { assembleContract, instrumentFormOf } from "../src/d4/contractMaker/assemble"
import {
  CLAUSE_TYPES,
  CONTRACT_TYPES,
  SYNTHETIC_SAMPLE_BANNER,
  getClauseType,
  getContractType,
} from "../src/d4/contractMaker/clauseLibrary"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { buildDocx, buildPdf, exportBytes, wrapPdfLines } from "../src/d4/contractMaker/exportBinary"
import { parseVariableMap, renderTemplate, validateTemplateAgainstSchema } from "../src/d4/templatesEngine/render"

const COMMON = {
  partyA: "Alpha (Pvt) Ltd",
  partyB: "Beta Traders",
  effectiveDate: "1 January 2026",
  governingCity: "Karachi",
}

describe("clause library catalogue", () => {
  it("lists more than 30 clause types and 30 contract types with unique ids", () => {
    expect(CLAUSE_TYPES.length).toBeGreaterThanOrEqual(30)
    expect(CONTRACT_TYPES.length).toBe(30)
    expect(new Set(CLAUSE_TYPES.map((c) => c.id)).size).toBe(CLAUSE_TYPES.length)
    expect(new Set(CONTRACT_TYPES.map((c) => c.id)).size).toBe(CONTRACT_TYPES.length)
    expect(getClauseType("parties")?.name).toBe("Parties")
    expect(getContractType("nda")?.id).toBe("nda")
    expect(getClauseType("constructor")).toBeNull()
    expect(getContractType("nda")?.defaultClauseTypeIds.length).toBeGreaterThan(4)
  })

  it("labels every seed body as a synthetic sample and marks Pakistani-law references", () => {
    for (const clause of CLAUSE_TYPES) {
      expect(clause.syntheticBody.startsWith(SYNTHETIC_SAMPLE_BANNER)).toBe(true)
      expect(clause.syntheticBody).not.toMatch(/\{\{#unless\}\}/)
      const lawHits = clause.syntheticBody.match(
        /Contract Act 1872|Stamp Act 1899|Arbitration Act 1940|Companies Act 2017|Income Tax Ordinance 2001|Prevention of Corruption Act 1947|National Accountability Ordinance 1999|\bPDPA\b/g
      )
      if (lawHits) {
        const markers = clause.syntheticBody.split("[REQUIRES VERIFICATION]").length - 1
        expect(markers, clause.id).toBeGreaterThanOrEqual(lawHits.length)
      }
    }
  })

  it("renders every seed body against its schema with common facts plus empty optionals", () => {
    for (const clause of CLAUSE_TYPES) {
      const values: Record<string, string> = { ...COMMON }
      for (const v of clause.variables) {
        if (v.required && values[v.name] === undefined) values[v.name] = `recorded-${v.name}`
      }
      const result = renderTemplate(clause.syntheticBody, clause.variables, values)
      expect(result.ok, `${clause.id} ${!result.ok ? result.error.detail : ""}`).toBe(true)
      if (result.ok) {
        expect(result.text).toContain(SYNTHETIC_SAMPLE_BANNER)
        expect(result.text).not.toMatch(/\{\{/)
      }
    }
  })

  it("assembles every contract type's default clauses from common facts only", () => {
    for (const type of CONTRACT_TYPES) {
      for (const id of type.defaultClauseTypeIds) {
        const clause = getClauseType(id)
        expect(clause, `${type.id}.${id}`).not.toBeNull()
        const result = renderTemplate(clause!.syntheticBody, clause!.variables, COMMON)
        expect(result.ok, `${type.id}.${id} ${!result.ok ? result.error.detail : ""}`).toBe(true)
      }
    }
  })
})

describe("templates engine renderer", () => {
  const schema = [
    { name: "partyA", required: true, description: "A" },
    { name: "flag", required: false, description: "flag" },
  ]

  it("substitutes variables and keeps or drops if/unless blocks", () => {
    const source = "Hello {{partyA}}.{{#if flag}} yes{{/if}}{{#unless flag}} no{{/unless}}"
    expect(renderTemplate(source, schema, { partyA: "Alpha", flag: "1" })).toEqual({ ok: true, text: "Hello Alpha. yes" })
    expect(renderTemplate(source, schema, { partyA: "Alpha" })).toEqual({ ok: true, text: "Hello Alpha. no" })
    expect(renderTemplate(source, schema, { partyA: "Alpha", flag: "false" })).toEqual({ ok: true, text: "Hello Alpha. no" })
  })

  it("fails closed on missing required, unknown, or malformed tags", () => {
    expect(renderTemplate("{{partyA}}", schema, {})).toEqual({
      ok: false,
      error: { code: "missing_variable", detail: "partyA" },
    })
    expect(renderTemplate("{{unknown}}", schema, { partyA: "A" })).toEqual({
      ok: false,
      error: { code: "unknown_variable", detail: "unknown" },
    })
    expect(renderTemplate("{{#if flag}}x{{/unless}}", schema, { partyA: "A" }).ok).toBe(false)
    expect(renderTemplate("{{#if flag}}x", schema, { partyA: "A" }).ok).toBe(false)
  })

  it("rejects a body that names a variable missing from the schema", () => {
    const checked = validateTemplateAgainstSchema("Hello {{partyBB}} and {{partyA}}.", schema)
    expect(checked).toEqual({ ok: false, error: { code: "unknown_variable", detail: "partyBB" } })
    expect(validateTemplateAgainstSchema("Hello {{partyA}}.", schema).ok).toBe(true)
  })

  it("refuses a non-object variables map", () => {
    expect(parseVariableMap(null)).toEqual({ error: "invalid_variables" })
    expect(parseVariableMap(["a"])).toEqual({ error: "invalid_variables" })
    expect(parseVariableMap({ partyA: 1 })).toEqual({ error: "invalid_variables" })
    expect(parseVariableMap({ partyA: "Alpha" })).toEqual({ partyA: "Alpha" })
  })
})

describe("assembly and export", () => {
  it("numbers clauses and records provenance", () => {
    const text = assembleContract("NDA", [
      {
        clauseTypeId: "parties",
        heading: "Parties",
        body: "THIS AGREEMENT is made.",
        provenance: { kind: "synthetic_seed", templateId: null, templateVersion: null },
      },
      {
        clauseTypeId: "confidentiality",
        heading: "Confidentiality",
        body: "Keep secrets.",
        provenance: { kind: "firm_template", templateId: "tmpl1", templateVersion: 2 },
      },
    ])
    expect(text).toContain("NDA")
    expect(text).toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(text).toContain("1. Parties")
    expect(text).toContain("Source: labelled synthetic seed (style only).")
    expect(text).toContain("2. Confidentiality")
    expect(text).toContain("Source: firm template tmpl1 v2. [REQUIRES VERIFICATION]")
    expect(text).toContain("IN WITNESS WHEREOF")
  })

  it("drops the synthetic banner only when every clause is a partner-approved firm template", () => {
    const firm = {
      clauseTypeId: "parties" as const,
      heading: "Parties",
      body: "FIRM STYLE. [REQUIRES VERIFICATION]",
      provenance: { kind: "firm_template" as const, templateId: "tmpl1", templateVersion: 1 },
    }
    const seed = {
      clauseTypeId: "confidentiality" as const,
      heading: "Confidentiality",
      body: "Keep secrets.",
      provenance: { kind: "synthetic_seed" as const, templateId: null, templateVersion: null },
    }
    expect(assembleContract("All firm", [firm, { ...firm, clauseTypeId: "confidentiality" }])).not.toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(assembleContract("Mixed", [firm, seed])).toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(assembleContract("Empty", [])).toContain(SYNTHETIC_SAMPLE_BANNER)
  })

  it("renders board and shareholder resolutions in resolution form, not as two-party agreements", () => {
    for (const typeId of ["board_resolution", "shareholder_resolution"] as const) {
      const type = getContractType(typeId)
      expect(type, typeId).not.toBeNull()
      const assembled = assembleContract(
        type!.name,
        type!.defaultClauseTypeIds.map((id) => {
          const clause = getClauseType(id)!
          const rendered = renderTemplate(clause.syntheticBody, clause.variables, COMMON)
          expect(rendered.ok, `${typeId}.${id}`).toBe(true)
          return {
            clauseTypeId: id,
            heading: clause.name,
            body: rendered.ok ? rendered.text : "",
            provenance: { kind: "synthetic_seed" as const, templateId: null, templateVersion: null },
          }
        }),
        instrumentFormOf(typeId)
      )
      expect(assembled, typeId).not.toMatch(/\bBETWEEN\b/)
      expect(assembled, typeId).not.toMatch(/consideration/i)
      expect(assembled, typeId).not.toMatch(/First Party|Second Party/)
      expect(assembled, typeId).toContain("RESOLVED THAT")
      expect(assembled, typeId).toMatch(/Chair \/ Director \/ Company Secretary/)
      expect(assembled, typeId).toContain("[REQUIRES VERIFICATION]")
      expect(assembled, typeId).toContain("Companies Act 2017")
      expect(assembled, typeId).not.toMatch(/Companies Act 2017(?! \[REQUIRES VERIFICATION\])/)
      expect(assembled, typeId).not.toContain("IN WITNESS WHEREOF")
    }
  })

  it("names guarantor/creditor/debtor, escrow agent, and novation outgoing/incoming/continuing parties", () => {
    const guarantee = getClauseType("guarantee_parties")!.syntheticBody
    expect(guarantee).toContain("Guarantor")
    expect(guarantee).toContain("Creditor")
    expect(guarantee).toContain("Principal Debtor")
    const escrow = getClauseType("escrow_parties")!.syntheticBody
    expect(escrow).toContain("Escrow Agent")
    expect(escrow).toContain("First Party")
    expect(escrow).toContain("Second Party")
    const novation = getClauseType("novation_parties")!.syntheticBody
    expect(novation).toContain("Outgoing Party")
    expect(novation).toContain("Incoming Party")
    expect(novation).toContain("Continuing Party")
    expect(getContractType("guarantee_agreement")!.defaultClauseTypeIds[0]).toBe("guarantee_parties")
    expect(getContractType("escrow_agreement")!.defaultClauseTypeIds[0]).toBe("escrow_parties")
    expect(getContractType("deed_of_novation")!.defaultClauseTypeIds[0]).toBe("novation_parties")
  })

  it("keeps the PDPA reference labelled [REQUIRES VERIFICATION]", () => {
    const body = getClauseType("data_protection")!.syntheticBody
    expect(body).toMatch(/PDPA \[REQUIRES VERIFICATION\]/)
    expect(body).toContain("Personal Data Protection Bill")
  })

  it("insertClause and applyTemplate re-check caller clearance and raise on a privileged template", () => {
    const src = readFileSync(resolve(__dirname, "../src/d4/contractMaker/ops.ts"), "utf8")
    const insert = src.slice(src.indexOf("export const insertClauseOp"), src.indexOf("export const applyTemplateOp"))
    const apply = src.slice(src.indexOf("export const applyTemplateOp"), src.indexOf("export const getContractOp"))
    expect(insert).toContain("loadContractForCaller")
    expect(insert).toContain("raiseClassification")
    expect(insert).toContain("caller.clearanceLevel")
    expect(insert).toContain("withinClearance(current.classification, caller.clearanceLevel)")
    expect(apply).toContain("loadContractForCaller")
    expect(apply).toContain("raiseClassification")
    expect(apply).toContain("withinClearance(current.classification, caller.clearanceLevel)")
    expect(apply).toMatch(/loadFirmTemplateVersion\(\s*caller\.firmId,\s*templateId,\s*caller\.clearanceLevel/)
    expect(apply).toMatch(/renderSlot\([\s\S]*caller\.clearanceLevel/)
  })

  it("writes a ZIP DOCX and a PDF 1.4", () => {
    const docx = buildDocx("Title", "Body line")
    expect(docx.subarray(0, 4).toString("binary")).toBe("PK\u0003\u0004")
    const localNameLen = docx.readUInt16LE(26)
    const name = docx.subarray(30, 30 + localNameLen).toString("utf8")
    expect(name).toBe("[Content_Types].xml")
    const compSize = docx.readUInt32LE(18)
    const dataStart = 30 + localNameLen
    const inflated = inflateRawSync(docx.subarray(dataStart, dataStart + compSize)).toString("utf8")
    expect(inflated).toContain("word/document.xml")

    const pdf = buildPdf("Title", "Body line")
    expect(pdf.toString("utf8").startsWith("%PDF-1.4")).toBe(true)
    expect(pdf.toString("utf8")).toContain("%%EOF")
    expect(pdf.toString("utf8")).toContain("(Title) Tj")

    const exported = exportBytes("docx", "T", "B")
    expect(exported.extension).toBe("docx")
    expect(exported.mediaType).toContain("wordprocessingml")
    expect(exportBytes("pdf", "T", "B").extension).toBe("pdf")
  })

  it("wraps long PDF lines and paginates instead of dropping text", () => {
    const long = "alpha ".repeat(40).trim()
    const wrapped = wrapPdfLines(long)
    expect(wrapped.length).toBeGreaterThan(1)
    expect(wrapped.join(" ").replaceAll("  ", " ")).toContain("alpha")
    expect(wrapped.every((line) => line.length <= 90)).toBe(true)

    const many = Array.from({ length: 120 }, (_, i) => `Clause line ${i} unique-${i}`).join("\n")
    const pdf = buildPdf("Title", many)
    const text = pdf.toString("utf8")
    expect(text).toContain("/Count 3")
    expect(text).toContain("(Clause line 0 unique-0) Tj")
    expect(text).toContain("(Clause line 119 unique-119) Tj")

    const bannerPdf = buildPdf("Title", SYNTHETIC_SAMPLE_BANNER).toString("utf8")
    expect(bannerPdf).toContain("--")
    expect(bannerPdf).not.toContain("\u2014")
  })
})
