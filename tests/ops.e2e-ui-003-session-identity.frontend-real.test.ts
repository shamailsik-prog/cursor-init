import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

/**
 * E2E-UI-003. The operator console must not ship actor ids or a firm the
 * session gate would reject. The Playwright spec on the emulators is the
 * runtime proof; this locks the call sites those flows use.
 */
describe("E2E-UI-003 /ops acting identity", () => {
  it("binds confirm engagement and the tenancy audit to the signed-in session", () => {
    const source = readFileSync("app/ops/operator-audit-console.tsx", "utf8")

    expect(source).toContain("const sessionUserId = consoleAuth.user?.uid")
    expect(source).toContain("const partnerId = sessionUserId")
    expect(source).toContain("firmId: sessionFirmId")
    expect(source).toContain('data-testid="ops-sign-in-required"')
    expect(source).toContain('action: "confirm_engagement"')
    expect(source).toContain('path: "/api/d1/matters"')
    expect(source).toContain('path: "/api/p5/tenancy"')
    expect(source).toContain('view: "audit"')

    const pageSource = readFileSync("app/ops/page.tsx", "utf8")
    const provider = readFileSync("app/console-auth-provider.tsx", "utf8")
    const banner = readFileSync("app/console-auth-banner.tsx", "utf8")
    const panel = readFileSync("app/session-actor-panel.tsx", "utf8")
    expect(pageSource).toContain('key={useConsoleAuth().user?.uid ?? "signed-out"}')
    const signIn = provider.slice(provider.indexOf("const signIn = useCallback"))
    const signOut = provider.slice(provider.indexOf("const signOutUser = useCallback"))
    expect(signIn).toContain("if (flowBusy)")
    expect(signIn).toContain("setError(FLOW_HELD)")
    expect(signOut).toContain("if (flowBusy)")
    expect(signOut).toContain("setError(FLOW_HELD)")
    expect(provider).toContain("A step is still running. Wait for it to finish before changing session.")
    expect(provider).toContain("acquireFlow")
    expect(provider).toContain("releaseFlow")
    expect(provider).not.toContain("setFlowBusy")
    expect(source).toContain("consoleAuth.acquireFlow()")
    expect(source).toContain("consoleAuth.releaseFlow(flowToken)")
    expect(source).not.toContain("setFlowBusy")
    expect(banner).toContain("disabled={auth.flowBusy}")
    expect(panel).toContain("disabled={auth.flowBusy}")

    for (const banned of [
      "partner_a",
      "partner_b",
      "associate_a",
      "clerk_a",
      "firmA",
      "client_a",
      "Defaults match runtime seeded users",
    ]) {
      expect(source, banned).not.toContain(banned)
    }
  })
})
