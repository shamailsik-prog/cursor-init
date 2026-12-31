import { describe, expect, it } from "vitest"
import { ARTIFACT_TYPES, SEARCH_MODE } from "../src/d5/internalDiscovery/types"

describe("d5 internal discovery types", () => {
  it("declares keyword mode and artefact allowlist", () => {
    expect(SEARCH_MODE).toBe("keyword")
    expect(ARTIFACT_TYPES).toContain("research_note")
    expect(ARTIFACT_TYPES).toContain("draft")
  })
})