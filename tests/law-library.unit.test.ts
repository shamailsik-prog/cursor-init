import { describe, expect, it } from "vitest"
import { newStore } from "@/platform/spine/store"
import {
  judgmentVisible,
  memoryLawLibrarySource,
  parseBrowseQuery,
  registerLawLibraryLinks,
  statuteHref,
  citationHref,
} from "@/services/d5-2/lawLibrary"

describe("law library (Module 34)", () => {
  it("builds stable viewer routes", () => {
    expect(statuteHref("abc")).toBe("/library/statutes/abc")
    expect(citationHref("j1")).toBe("/library/citations/j1")
  })

  it("respects clearance ranks on judgments", () => {
    expect(judgmentVisible("public", 0)).toBe(true)
    expect(judgmentVisible("confidential", 1)).toBe(false)
    expect(judgmentVisible("confidential", 2)).toBe(true)
  })

  it("memory source lists sections and related judgments", async () => {
    const store = newStore()
    store.sectionVersions.push({
      sectionId: "contract-act-1872/s302",
      versionNo: 1,
      effectiveFrom: "1872-01-01",
      effectiveTo: null,
      text: "Punishment for murder.",
    })
    store.judgments.set("j-murder-1", {
      id: "j-murder-1",
      title: "Synthetic murder appeal",
      benchType: "division",
      citation: "2099 SCMR 9001",
    })
    registerLawLibraryLinks(store, [{ sectionId: "contract-act-1872/s302", judgmentId: "j-murder-1" }])
    const source = memoryLawLibrarySource(store)
    const browse = await source.browse(parseBrowseQuery({ jurisdiction: "Federal" }), "privileged")
    expect(browse.items.some((i) => i.sectionId === "contract-act-1872/s302")).toBe(true)
    const related = await source.relatedJudgments(
      { sectionId: "contract-act-1872/s302", limit: 10 },
      "privileged"
    )
    expect(related.items).toHaveLength(1)
    expect(related.items[0]!.citationHref).toBe("/library/citations/j-murder-1")
  })
})