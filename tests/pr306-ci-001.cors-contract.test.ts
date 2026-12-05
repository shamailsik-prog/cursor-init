/**
 * PR306-CI-001 / PR306-CI-002: the deploy contract names the browser Functions
 * URL and the origin allowlist. Fails while the manifest's Vercel step names
 * only the server variable and the runbook does not mention the allowlist.
 */
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")

describe("PR306-CI-001 deploy contract", () => {
  it("names the browser Functions URL and the console origin allowlist", () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, "infra/deploy-manifest.json"), "utf8")) as {
      runbook?: { orderedSteps?: string[] }
    }
    const steps = manifest.runbook?.orderedSteps ?? []
    const joined = steps.join("\n")
    expect(joined).toContain("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
    expect(joined).toContain("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    const text = JSON.stringify(manifest)
    expect(text).toContain("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
    expect(text).toContain("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    const runbook = readFileSync(path.join(ROOT, "docs/deploy/RELEASE_RUNBOOK.md"), "utf8")
    expect(runbook).toContain("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL")
    expect(runbook).toContain("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    expect(runbook.toLowerCase().indexOf("next_public_sikander_functions_api_base_url")).toBeGreaterThan(
      runbook.toLowerCase().indexOf("terraform apply stage 2")
    )
    // Firebase reads the env file at deploy, so the allowlist is written before that step.
    const runbookLower = runbook.toLowerCase()
    const allowlistAt = runbookLower.indexOf("set sikander_console_allowed_origins on the functions deploy env")
    expect(allowlistAt).toBeGreaterThan(runbookLower.indexOf("write functions/.env.<projectid> ingress and proxy settings"))
    expect(allowlistAt).toBeLessThan(runbookLower.indexOf("firebase deploy"))
  })
})
