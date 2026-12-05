import { expect, test } from "@playwright/test"

/**
 * E2E-UI-003. The operator console must call as the signed-in Firebase user.
 *
 * This spec uses the Next routes `/api/d1/matters` (confirm engagement) and
 * `/api/p5/tenancy` (audit read). It does not depend on the separate base-URL
 * bug E2E-UI-001: those two paths stay on Next (`CONSOLE_NEXT_ONLY_API_PREFIXES`).
 *
 * The matter is opened by the Cloud Functions emulator before the browser
 * starts (`scripts/seed-e2e-ops-matter.mjs`). The test does not type an actor
 * id. It uses whatever identity the /ops page presents after sign-in.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set (see scripts/e2e-ops-session-identity.sh)`)
  return value
}

test("signed-in /ops confirm engagement and tenancy audit are not IDENTITY_MISMATCH", async ({ page }) => {
  test.setTimeout(180_000)
  const email = requiredEnv("E2E_CONSOLE_EMAIL")
  const password = requiredEnv("E2E_CONSOLE_PASSWORD")
  const matterId = requiredEnv("E2E_OPS_MATTER_ID")
  const uid = requiredEnv("E2E_OPS_UID")
  const firmId = requiredEnv("E2E_OPS_FIRM_ID")

  await page.goto("/ops")
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  // Defaults the page presents. Do not type an actor id or a firm id.
  await expect(page.getByRole("button", { name: /Confirm engagement/ })).toBeVisible()
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill(matterId)

  const confirmResponse = page.waitForResponse(
    (res) => res.url().includes("/api/d1/matters") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: /Confirm engagement/ }).click()
  const confirm = await confirmResponse
  const confirmText = await confirm.text()
  expect(confirm.status(), confirmText).toBe(200)
  expect(confirmText).not.toContain("IDENTITY_MISMATCH")
  expect(confirm.request().headers()["x-firm-id"]).toBe(firmId)
  const posted = confirm.request().postData() ?? ""
  expect(posted).toContain(`"actorId":"${uid}"`)
  expect(posted).toContain(`"matterId":"${matterId}"`)
  expect(posted).not.toContain("partner_a")
  expect(posted).not.toContain("partner_b")
  expect(posted).not.toContain("associate_a")
  expect(posted).not.toContain("clerk_a")
  expect(posted).not.toContain("firmA")
  expect(posted).not.toContain("client_a")

  const auditResponse = page.waitForResponse(
    (res) => res.url().includes("/api/p5/tenancy") && res.url().includes("view=audit")
  )
  await page.getByRole("button", { name: /Read tenancy audit/ }).click()
  const audit = await auditResponse
  const auditText = await audit.text()
  expect(audit.status(), auditText).toBe(200)
  expect(auditText).not.toContain("IDENTITY_MISMATCH")
  const auditUrl = audit.url()
  expect(auditUrl).toContain(`actorId=${encodeURIComponent(uid)}`)
  expect(auditUrl).toContain(`firmId=${encodeURIComponent(firmId)}`)
  expect(auditUrl).not.toContain("partner_a")
  expect(auditUrl).not.toContain("firmA")
})

test("unsigned /ops shows sign-in required and does not call the API", async ({ page }) => {
  const apiCalls: string[] = []
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname
    if (path.startsWith("/api/")) apiCalls.push(`${req.method()} ${path}`)
  })

  await page.goto("/ops")
  await expect(page.getByTestId("ops-sign-in-required")).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("button", { name: /Confirm engagement/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Read tenancy audit/ })).toHaveCount(0)
  await expect(page.getByText("Defaults match runtime seeded users")).toHaveCount(0)
  expect(apiCalls).toEqual([])
})
