import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("L11.2 strategy screen wiring", () => {
  it("calls the strategy routes and keeps the verification mark", () => {
    const src = readFileSync(resolve(__dirname, "../app/practice/matters/[matterId]/strategy/page.tsx"), "utf8")
    expect(src).toContain("/api/d5/argument-strategy/listStrategyInputs")
    expect(src).toContain("/api/d5/argument-strategy/buildStrategy")
    expect(src).toContain("/api/d5/argument-strategy/exportStrategy")
    expect(src).toContain("[REQUIRES VERIFICATION]")
    expect(src).toContain("strategy-build")
    const nav = readFileSync(resolve(__dirname, "../app/practice/matter-nav.tsx"), "utf8")
    expect(nav).toContain("/strategy")
    expect(nav).toContain("Argument strategy")
    expect(nav).toContain("Arguments")
    expect(nav).toContain("Contract Maker")
    expect(nav).toContain("Vault")
  })
})
