import { expect, test } from "@playwright/test"

/**
 * Module 16 Knowledge screen. Partner-supplied sources only. No URL fetch.
 * Synthetic emulator data only.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("knowledge screen is on the practice nav and injects pasted text", async ({ page }) => {
  await page.goto("/practice/knowledge")
  await expect(page.getByTestId("knowledge-heading")).toHaveText("Knowledge")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Research" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Knowledge" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Compendium" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Court presence" })).toBeVisible()

  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.getByTestId("knowledge-title").fill("Synthetic Drafting DNA")
  await page.getByTestId("knowledge-text").fill("Synthetic opening for a bail petition under section 497.")
  const injected = page.waitForResponse(
    (res) => res.url().includes("/api/d5/knowledge/injectSource") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("knowledge-inject").click()
  const response = await injected
  expect(response.status()).toBe(200)
  await expect(page.getByTestId("knowledge-unverified-banner")).toBeVisible()
  await expect(page.getByTestId("knowledge-search")).toBeVisible()
  await expect(page.getByTestId("knowledge-list")).toBeVisible()
})
