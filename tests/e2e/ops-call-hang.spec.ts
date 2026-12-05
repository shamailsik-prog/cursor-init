import { expect, test, type Page } from "@playwright/test"

/**
 * E-R5-01. A console call with no caller timeout must still surface the
 * default timeout. A mutant that drops that default leaves this spec hanging
 * until the Playwright limit.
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

test("a hung ops call surfaces the console timeout", async ({ page }) => {
  test.setTimeout(85_000)
  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(requiredEnv("E2E_OPS_UID"))
  await page.route("**/api/p5/tenancy**", async (route) => {
    if (route.request().url().includes("view=audit")) {
      await new Promise(() => {})
      return
    }
    await route.continue()
  })
  await page.getByRole("button", { name: /Read tenancy audit/ }).click()
  await expect(page.getByText("Console call timed out; it may already have reached the server. Check the audit log.")).toBeVisible({
    timeout: 70_000,
  })
})
