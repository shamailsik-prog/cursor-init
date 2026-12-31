import { crc32 } from "node:zlib"
import { describe, expect, it } from "vitest"
import { docxPlainText } from "@/platform/d3/docxText"
import { docxCritiqueText } from "../src/d4/draftCritique/docxSource"
import { markUnverified, runDeterministicCritique } from "../src/d4/draftCritique/engine"
import { draftCritiqueId } from "../src/d4/draftCritique/ids"
import { ADVISORY_BANNER, MAX_SOURCE_CHARS, REQUIRES_VERIFICATION, SUPPORTED_REASON } from "../src/d4/draftCritique/types"

function storedDocx(paragraphs: string[]): Buffer {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r></w:p>`)
    .join("")
  const xml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    "utf8"
  )
  const name = Buffer.from("word/document.xml", "utf8")
  const crc = crc32(xml) >>> 0
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(xml.length, 18)
  local.writeUInt32LE(xml.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(xml.length, 20)
  central.writeUInt32LE(xml.length, 24)
  central.writeUInt16LE(name.length, 28)
  const localPart = Buffer.concat([local, name, xml])
  const centralPart = Buffer.concat([central, name])
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralPart.length, 12)
  eocd.writeUInt32LE(localPart.length, 16)
  return Buffer.concat([localPart, centralPart, eocd])
}

describe("L11.1 draft critique engine", () => {
  it("names missing sections and ties contentions to quoted passages", () => {
    const text = [
      "IN THE HIGH COURT",
      "",
      "That the petitioner is entitled to relief because the order is unlawful.",
      "",
      "That the petitioner is entitled to relief because the order is unlawful.",
    ].join("\n")
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    expect(result.advisory).toBe(ADVISORY_BANNER)
    expect(result.gaps.length).toBeGreaterThan(0)
    expect(result.gaps[0]?.section.length).toBeGreaterThan(0)
    expect(result.gaps[0]?.reason).toBe(
      `The draft does not contain the expected section "${result.gaps[0]?.section}". ${REQUIRES_VERIFICATION}`
    )
    expect(result.gaps.some((row) => row.section === "impugned Order Or Act")).toBe(true)
    expect(result.contentions.length).toBeGreaterThan(0)
    expect(result.contentions[0]?.passage.quote).toContain("That the petitioner")
    expect(["supported", "weak", "unsupported"]).toContain(result.contentions[0]?.mark)
    expect(result.repetitions.length).toBeGreaterThan(0)
    expect(result.readiness.verdict).toBe("not_ready")
  })

  it("marks a contention supported only from draft text, and tags citation-like suggestions", () => {
    const text = "That the applicant was arrested on 01.02.2024 under Annexure A."
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    const supported = result.contentions.find((row) => row.mark === "supported")
    expect(supported?.reason).toBe(`${SUPPORTED_REASON} ${REQUIRES_VERIFICATION}`)
    expect(supported?.passage.quote).toContain("01.02.2024")
    expect(markUnverified("Relief under section 497")).toBe(`Relief under section 497 ${REQUIRES_VERIFICATION}`)
    expect(markUnverified("plain drafting note")).toBe(`plain drafting note ${REQUIRES_VERIFICATION}`)
    expect(markUnverified("Relief under section 497")).toBe(`Relief under section 497 ${REQUIRES_VERIFICATION}`)
    expect(markUnverified("Relief under section 497").includes("49[REQUIRES")).toBe(false)
  })

  it("flags inconsistent dates and amounts", () => {
    const text = "The notice dated 01.02.2024 demands Rs 1000. A later notice dated 03.04.2024 demands Rs 2500."
    const result = runDeterministicCritique(text, "constitutional_petition_199")
    expect(result.inconsistencies.some((row) => row.kind === "date")).toBe(true)
    expect(result.inconsistencies.some((row) => row.kind === "amount")).toBe(true)
  })

  it("builds a stable critique id without slashes", () => {
    const id = draftCritiqueId("firm-a", "nonce-1")
    expect(id).toMatch(/^[a-f0-9]{32}$/)
    expect(id.includes("/")).toBe(false)
  })

  it("keeps DOCX text past the vault preview and marks an over-long source truncated", () => {
    const tail = "TAIL-SECTION-PRAYER"
    const long = `${"A".repeat(20_040)}\n${tail}`
    const bytes = storedDocx([long])
    const preview = docxPlainText(bytes)
    expect(preview?.includes(tail)).toBe(false)
    const extracted = docxCritiqueText(bytes)
    expect(extracted?.truncated).toBe(false)
    expect(extracted?.text.includes(tail)).toBe(true)
    const over = storedDocx([`${"B".repeat(MAX_SOURCE_CHARS + 20)}`])
    expect(docxCritiqueText(over)?.truncated).toBe(true)
  })
})
