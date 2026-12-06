import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

/**
 * The functions bundle defines process.env.NODE_ENV as the string production.
 * A direct comparison in the document vault was folded to `if (true)`, so the
 * emulator refused every memory and filesystem read and onJobCreated threw
 * object_unavailable. The refusal has to stay in the bundle and stay conditional.
 */
describe("functions document-object bundle", () => {
  it("does not fold non-S3 reads into an unconditional production refusal", () => {
    const bundle = readFileSync(path.join(__dirname, "../lib/index.js"), "utf8")
    const needle = "production document object reads require s3:// storage paths"
    const at = bundle.indexOf(needle)
    expect(at).toBeGreaterThan(0)
    const window = bundle.slice(Math.max(0, at - 220), at)
    expect(window).not.toContain("if (true)")
    expect(bundle).toContain("FUNCTIONS_EMULATOR")
  })
})
