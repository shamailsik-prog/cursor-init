import { expect, test, type Page } from "@playwright/test"

/**
 * Leg B. A switched-off /ops action must not open the second-approver prompt,
 * and a non-2xx response must not be painted as success.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set (see scripts/e2e-ops-session-identity.sh)`)
  return value
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

test("a 404 on a closure action is not shown as success", async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill("matter-synthetic")

  const response = page.waitForResponse(
    (res) => res.url().includes("/api/d4/filings") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: /set_closure_adjudication_debt_burndown_target/ }).click()
  const filings = await response
  expect(filings.status()).toBe(404)
  const outcome = page.getByTestId("ops-step-outcome")
  await expect(outcome).toBeVisible()
  await expect(outcome).not.toHaveAttribute("data-outcome", "success")
  await expect(outcome).not.toHaveClass(/emerald/)
  await expect(outcome).not.toContainText("action sent")
  const badge = page.getByTestId("ops-log-outcome").first()
  await expect(badge).not.toHaveAttribute("data-outcome", "success")
})

test("Batch E on a switched-off layer does not prompt and does not count 404s as success", async ({ page }) => {
  test.setTimeout(240_000)
  const mints: string[] = []
  page.on("request", (req) => {
    if (!req.url().includes("/api/p5/dual-control")) return
    const body = req.postData() ?? ""
    if (body.includes("idToken")) mints.push(body)
  })
  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill("matter-synthetic")
  await page.locator("label").filter({ hasText: /^packageId/ }).locator("input").fill("package-synthetic")
  await page.getByRole("button", { name: /Batch E actions/ }).click()

  const outcome = page.getByTestId("ops-step-outcome")
  await expect(outcome).toBeVisible({ timeout: 160_000 })
  await expect(page.getByTestId("second-actor-dialog")).toBeHidden()
  await expect(outcome).not.toHaveAttribute("data-outcome", "success")
  await expect(outcome).not.toHaveClass(/emerald/)
  await expect(page.getByTestId("ops-batch-summary")).toContainText("0 succeeded")
  const items = page.getByTestId("ops-batch-item")
  expect(await items.count()).toBeGreaterThan(30)
  const count = await items.count()
  for (let index = 0; index < count; index += 1) {
    await expect(items.nth(index)).not.toHaveAttribute("data-outcome", "success")
  }
  const badges = page.getByTestId("ops-log-outcome")
  const badgeCount = await badges.count()
  for (let index = 0; index < badgeCount; index += 1) {
    const status = await badges.nth(index).getAttribute("data-http-status")
    if (status && Number(status) >= 400) {
      await expect(badges.nth(index)).not.toHaveAttribute("data-outcome", "success")
    }
  }
  expect(mints).toEqual([])
})
