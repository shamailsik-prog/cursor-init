import { describe, expect, it } from "vitest"
import { chunkText, keywordsOf } from "../src/d5/knowledge/chunk"
import { markUnverifiedExcerpt, maxClassification, neverLower, REQUIRES_VERIFICATION } from "../src/d5/knowledge/classify"
import { knowledgeChunkId, knowledgeSourceId, knowledgeTermId } from "../src/d5/knowledge/ids"
import { CHUNK_CHARS, MAX_CHUNKS } from "../src/d5/knowledge/types"

describe("Module 16 knowledge chunking", () => {
  it("extracts unique lowercase tokens of length >= 3 and drops stopwords", () => {
    expect(keywordsOf("The bail and the bail hearing under section 497")).toEqual([
      "bail",
      "hearing",
      "section",
      "497",
    ])
  })

  it("returns no chunks for blank text", () => {
    expect(chunkText("   \n\t  ")).toEqual([])
  })

  it("caps overlapping windows and carries keywords on each chunk", () => {
    const text = `${"alpha bail clause ".repeat(80)}omega`
    const chunks = chunkText(text)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks[0]?.index).toBe(0)
    expect(chunks[0]?.keywords.includes("bail")).toBe(true)
    expect(chunks[1]?.index).toBe(1)
    expect(chunks.every((row) => row.text.length <= 700)).toBe(true)
  })

  it("caps chunk count at MAX_CHUNKS (K03)", () => {
    const text = "keyword ".repeat(CHUNK_CHARS * (MAX_CHUNKS + 5))
    const chunks = chunkText(text)
    expect(MAX_CHUNKS).toBe(48)
    expect(chunks).toHaveLength(MAX_CHUNKS)
    expect(chunks[MAX_CHUNKS - 1]?.index).toBe(MAX_CHUNKS - 1)
    expect(chunks.length).toBeLessThanOrEqual(MAX_CHUNKS)
  })
})

describe("Module 16 knowledge provenance", () => {
  it("tags citation-like excerpts at the boundary and leaves non-citation text unmarked", () => {
    expect(markUnverifiedExcerpt("Opening under section 497 CrPC.")).toContain(REQUIRES_VERIFICATION)
    expect(markUnverifiedExcerpt("Opening under section 497 CrPC.")).toMatch(/497 CrPC\.? \[REQUIRES VERIFICATION\]$/)
    expect(markUnverifiedExcerpt("plain drafting note without authorities")).toBe("plain drafting note without authorities")
    expect(markUnverifiedExcerpt("already tagged [REQUIRES VERIFICATION]")).toBe("already tagged [REQUIRES VERIFICATION]")
  })
})

describe("Module 16 knowledge classification", () => {
  it("never lowers a stored privileged label on reindex", () => {
    expect(neverLower("privileged", "internal")).toBe("privileged")
    expect(neverLower("internal", "privileged")).toBe("privileged")
    expect(maxClassification("public", "confidential", "internal")).toBe("confidential")
  })
})

describe("Module 16 knowledge ids", () => {
  it("uses equality-friendly document ids without slashes", () => {
    const sourceId = knowledgeSourceId("firm-a", "nonce-1")
    expect(sourceId.startsWith("kns_")).toBe(true)
    expect(sourceId.includes("/")).toBe(false)
    expect(knowledgeChunkId(sourceId, 3)).toBe(`${sourceId}_0003`)
    expect(knowledgeTermId("firm-a", "bail")).not.toBe(knowledgeTermId("firm-b", "bail"))
  })
})
