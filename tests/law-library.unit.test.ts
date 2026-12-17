import { describe, expect, it } from "vitest"
import { newStore } from "@/platform/spine/store"
import {
  classificationsAtOrBelow,
  escapeLikePattern,
  judgmentVisible,
  memoryLawLibrarySource,
  type MemoryStatuteSectionVersion,
  parseBrowseQuery,
  parseRelatedQuery,
  registerLawLibraryLinks,
  statuteHref,
  citationHref,
} from "@/services/d5-2/lawLibrary"
import { PublicError } from "@/platform/http/publicError"

describe("law library (Module 34)", () => {
  it("builds stable viewer routes", () => {
    expect(statuteHref("abc")).toBe("/library/statutes/abc")
    expect(citationHref("j1")).toBe("/library/citations/j1")
  })

  it("rejects scientific-notation limits and overlong queries", () => {
    expect(() => parseBrowseQuery({ limit: "1e2" })).toThrow(PublicError)
    expect(() => parseRelatedQuery({ sectionId: "abc", q: "x".repeat(201) })).toThrow(PublicError)
    expect(() => parseBrowseQuery({ actId: "not-uuid" })).toThrow(PublicError)
  })

  it("escapes LIKE metacharacters and builds clearance label lists", () => {
    expect(escapeLikePattern("100%_")).toBe("100!%!_")
    expect(escapeLikePattern("a\\b")).toBe("a!\\b")
    expect(escapeLikePattern("!")).toBe("!!")
    expect(classificationsAtOrBelow(1)).toEqual(["public", "internal"])
  })

  it("respects clearance ranks on judgments", () => {
    expect(judgmentVisible("public", 0)).toBe(true)
    expect(judgmentVisible("confidential", 1)).toBe(false)
    expect(judgmentVisible("confidential", 2)).toBe(true)
  })

  it("memory linkage is partial when only uncleared judgments cite the section (clearance probes)", async () => {
    const store = newStore()
    const sectionId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff"
    const otherSectionId = "dddddddd-eeee-ffff-0000-111111111111"
    const judgmentId = "cccccccc-dddd-eeee-ffff-000000000001"
    const publicJudgmentId = "eeeeeeee-ffff-0000-1111-222222222222"
    store.sectionVersions.push({
      sectionId,
      versionNo: 1,
      effectiveFrom: "2099-01-01",
      effectiveTo: null,
      text: "x",
    })
    store.judgments.set(judgmentId, {
      id: judgmentId,
      title: "Hidden",
      benchType: "division",
      citation: "2099 X 1",
      classification: "confidential",
    })
    store.judgments.set(publicJudgmentId, {
      id: publicJudgmentId,
      title: "Visible elsewhere",
      benchType: "division",
      citation: "2099 Y 2",
      classification: "public",
    })
    registerLawLibraryLinks(store, [
      { sectionId, judgmentId },
      { sectionId: otherSectionId, judgmentId: publicJudgmentId },
    ])
    const source = memoryLawLibrarySource(store)
    const related = await source.relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(related.sectionCitationLinkage).toBe("partial")
    expect(related.items).toHaveLength(0)
  })

  it("memory linkage is unavailable when every linker is above caller clearance", async () => {
    const store = newStore()
    const sectionId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff"
    const judgmentId = "cccccccc-dddd-eeee-ffff-000000000001"
    store.sectionVersions.push({
      sectionId,
      versionNo: 1,
      effectiveFrom: "2099-01-01",
      effectiveTo: null,
      text: "x",
    })
    store.judgments.set(judgmentId, {
      id: judgmentId,
      title: "Hidden",
      benchType: "division",
      citation: "2099 X 1",
      classification: "confidential",
    })
    registerLawLibraryLinks(store, [{ sectionId, judgmentId }])
    const source = memoryLawLibrarySource(store)
    const related = await source.relatedJudgments({ sectionId, limit: 10 }, "public")
    expect(related.sectionCitationLinkage).toBe("unavailable")
    expect(related.items).toHaveLength(0)
  })

  it("memory source lists sections and related judgments", async () => {
    const store = newStore()
    const sectionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    const judgmentId = "ffffffff-1111-2222-3333-444444444444"
    const sectionRow: MemoryStatuteSectionVersion = {
      sectionId,
      versionNo: 1,
      effectiveFrom: "2099-01-01",
      effectiveTo: null,
      text: "Synthetic 2099 fixture text only.",
      actName: "Synthetic Act 2099",
      statuteId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff",
      jurisdiction: "Fixture-Federal",
      sectionTitle: "§ 42 fixture",
    }
    store.sectionVersions.push(sectionRow)
    store.judgments.set(judgmentId, {
      id: judgmentId,
      title: "Synthetic appeal 2099-B",
      benchType: "division",
      citation: "2099 SCMR 9001",
      classification: "public",
    })
    registerLawLibraryLinks(store, [{ sectionId, judgmentId }])
    const source = memoryLawLibrarySource(store)
    const browse = await source.browse(parseBrowseQuery({ jurisdiction: "Fixture-Federal" }), "privileged")
    expect(browse.items.some((i) => i.sectionId === sectionId)).toBe(true)
    const related = await source.relatedJudgments({ sectionId, limit: 10 }, "privileged")
    expect(related.items).toHaveLength(1)
    expect(related.items[0]!.citationHref).toBe(`/library/citations/${judgmentId}`)
  })
})