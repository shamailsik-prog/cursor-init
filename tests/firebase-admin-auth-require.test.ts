/**
 * Vercel nodejs22.x loads serverExternalPackages with require().
 * firebase-admin -> jwks-rsa 4.1.0 does require("jose"). jose 6 is ESM-only,
 * so that require throws ERR_REQUIRE_ESM when Node's require(esm) is off
 * (the failure on the staging runtime). Node 22.12+ enables require(esm) by
 * default, which hides the bug in a plain node process. This test turns it off.
 */
import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")

describe("firebase-admin/auth require() without Node require(esm)", () => {
  it("loads under --no-experimental-require-module and imports a synthetic JWK", () => {
    const out = execFileSync(
      process.execPath,
      ["--no-experimental-require-module", path.join(ROOT, "scripts/require-firebase-admin-auth.cjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 20000 }
    )
    expect(out).toContain("AUTH_REQUIRE_OK")
  })
})
