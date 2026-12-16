import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { searchHitTarget } from "@/app/practice/statutes/search-hit"

const PAGE = "app/practice/statutes/page.tsx"
const OPS = "functions/src/d5/ops.ts"
const ADAPTER = "functions/src/d5/pgStatuteLibrary.ts"

describe("searchHitTarget (Codex 2: section hits open the provision)", () => {
  it("opens the section when sectionId is present, even if the act also has an id", () => {
    expect(
      searchHitTarget(
        { sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", statute: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
        { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }
      )
    ).toEqual({ kind: "section", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })
  })

  it("does not treat a blank sectionId as a provision", () => {
    expect(searchHitTarget({ sectionId: "   " }, { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })).toEqual({
      kind: "act",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    })
  })

  it("returns null rather than inventing an id", () => {
    expect(searchHitTarget({ sectionId: "" }, {})).toBeNull()
  })
})

describe("statutes viewer page (mutation locks)", () => {
  const source = readFileSync(PAGE, "utf8")
  const ops = readFileSync(OPS, "utf8")
  const adapter = readFileSync(ADAPTER, "utf8")

  it("does not invent an Act title or provision heading", () => {
    for (const invented of [
      "Pakistan Penal Code",
      "PPC 1860",
      "Whoever dishonestly issues a cheque",
      "Code of Criminal Procedure",
    ]) {
      expect(source, invented).not.toContain(invented)
    }
    expect(source).toContain("Section {String(sectionBody?.sectionNumber ?? \"\")}")
    expect(source).toContain("statute.shortName || statute.name")
    expect(source).not.toMatch(/\?\? ["']Pakistan/)
    expect(source).not.toMatch(/title=["']Pakistan/)
  })

  it("keeps section search hits scoped to openSection, not always openAct", () => {
    expect(source).toContain("import { searchHitTarget } from \"@/app/practice/statutes/search-hit\"")
    expect(source).toContain("const target = searchHitTarget(item, statute)")
    expect(source).toContain('data-open="section"')
    expect(source).toContain("onClick={() => void openSection(target.id)}")
    expect(source).toContain('data-open="act"')
    expect(source).toContain("onClick={() => void openAct(target.id)}")
  })

  it("renders corpus text as text, not HTML", () => {
    expect(source).not.toContain("dangerouslySetInnerHTML")
    expect(source).toContain("<pre className=\"whitespace-pre-wrap border p-3\">{versionText}</pre>")
  })

  it("rejects non-UUID section and statute ids before the library", () => {
    expect(ops).toContain("if (typeof value !== \"string\" || !UUID.test(value)) throw badQuery()")
    expect(ops).toContain("const sectionId = parseUuid(data.sectionId)")
    expect(ops).toContain("const statuteId = parseUuid(data.statuteId)")
    expect(adapter).toContain("if (!UUID.test(statuteId)) return null")
    expect(adapter).toContain("if (!UUID.test(sectionId)) return null")
  })

  it("surfaces pinStatuteSection through ApiOutcome (Codex 3)", () => {
    expect(source).toContain("const result = await postFunction(auth, \"/api/d5/library/pinStatuteSection\"")
    expect(source).toContain("setPinCall(result)")
    expect(source).toContain(
      "{pinCall ? <ApiOutcome step=\"pinStatuteSection\" status={pinCall.status} body={pinCall.body} identifier={null} /> : null}"
    )
  })

  it("sends the jurisdiction filter on search", () => {
    expect(source).toContain("jurisdiction: jurisdiction.trim() || undefined")
    expect(source).toContain('data-testid="statutes-jurisdiction"')
    expect(ops).toContain("lib.search({ act, section, q, jurisdiction, limit })")
  })
})
