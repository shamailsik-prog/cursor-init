import { describe, expect, it } from "vitest"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"
import { ARTIFACT_TYPES, SEARCH_MODE } from "../src/d5/internalDiscovery/types"
import { titleFor } from "../src/d5/internalDiscovery/text"
import { markUnverifiedExcerpt } from "../src/d5/knowledge/classify"
import { parseQueryText } from "../src/d5/internalDiscovery/access"
import { parseArtifactRef } from "../src/d5/internalDiscovery/search"

describe("d5 internal discovery types", () => {
  it("declares keyword mode and artefact allowlist", () => {
    expect(SEARCH_MODE).toBe("keyword")
    expect(ARTIFACT_TYPES).toContain("research_note")
    expect(ARTIFACT_TYPES).toContain("draft")
  })
})

describe("membershipIsActive", () => {
  it("treats absent active as active (A1)", () => {
    expect(membershipIsActive({ firmId: "f" })).toBe(true)
  })
  it("rejects explicit non-true active values", () => {
    expect(membershipIsActive({ active: false })).toBe(false)
    expect(membershipIsActive({ active: 0 })).toBe(false)
  })
})

describe("law marking V1", () => {
  it("tags PLD and SCMR strings for lawyer review", () => {
    const t = markUnverifiedExcerpt("See PLD 2099 SC 7777 and 2099 SCMR 9997")
    expect(t).toContain("[REQUIRES VERIFICATION]")
  })
  it("tags titles that cite law", () => {
    const title = titleFor("research_note", { proposition: "Bail under PLD 2099 SC 7777" }, "id-1")
    expect(title).toContain("[REQUIRES VERIFICATION]")
  })
})

describe("parseQueryText and parseArtifactRef enums", () => {
  it("E1/E2: rejects unknown artifact types", () => {
    expect(() =>
      parseArtifactRef({
        targetMatterId: "targetmatter01",
        artifactType: "not_a_type",
        artifactId: "noteabcd1234",
      })
    ).toThrow()
  })
  it("accepts allowlisted types", () => {
    const out = parseArtifactRef({
      targetMatterId: "targetmatter01",
      artifactType: "research_note",
      artifactId: "noteabcd1234",
    })
    expect(out.artifactType).toBe("research_note")
  })
  it("rejects too-short queries", () => {
    expect(() => parseQueryText("x")).toThrow()
  })
})