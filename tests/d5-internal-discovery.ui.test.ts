/**
 * Module 32 internal discovery screen markers.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("internal discovery practice screen", () => {
  it("wires searchInternal, getSimilarMatters and reuseArtifact", () => {
    const src = readFileSync(resolve(__dirname, "../app/practice/internal-discovery/page.tsx"), "utf8")
    expect(src).toContain("/api/d5/internal-discovery/searchInternal")
    expect(src).toContain("/api/d5/internal-discovery/getSimilarMatters")
    expect(src).toContain("/api/d5/internal-discovery/reuseArtifact")
    expect(src.toLowerCase()).toContain("keyword")
  })
})