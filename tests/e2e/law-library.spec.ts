import { expect, test } from "@playwright/test"

test.setTimeout(120_000)

test("law library console: browse screen loads after sign-in", async ({ page }) => {
  const email = process.env.E2E_CONSOLE_EMAIL
  const password = process.env.E2E_CONSOLE_PASSWORD
  if (!email || !password) {
    throw new Error("E2E_CONSOLE_EMAIL and E2E_CONSOLE_PASSWORD must be set (see scripts/e2e-law-library.sh)")
  }

  await page.goto("/")
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.goto("/library")
  await expect(page.getByRole("button", { name: "Browse statutes" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Law library" })).toBeVisible()

  const syntheticStatuteId = "e2e-synthetic-statute-2099-s99"
  const syntheticCitationId = "e2e-synthetic-judgment-2099-a1"

  await page.goto(`/library/statutes/${encodeURIComponent(syntheticStatuteId)}`)
  await expect(page.getByRole("heading", { name: "Statute section" })).toBeVisible()
  await expect(page.locator("code")).toContainText(syntheticStatuteId)

  await page.goto(`/library/citations/${encodeURIComponent(syntheticCitationId)}`)
  await expect(page.getByRole("heading", { name: "Citation / judgment" })).toBeVisible()
  await expect(page.locator("code")).toContainText(syntheticCitationId)
})