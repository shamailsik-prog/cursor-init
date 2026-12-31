import { expect, test } from "@playwright/test"

test.setTimeout(180_000)

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("associate roster screen is on the practice nav", async ({ page }) => {
  await page.goto("/practice/associate-roster")
  await expect(page.getByTestId("associate-roster-heading")).toHaveText("Associate roster")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Associate roster" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Court presence" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Knowledge" })).toBeVisible()
  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
  await expect(page.getByTestId("roster-mark")).toBeVisible()
  await expect(page.getByTestId("roster-export")).toBeVisible()
})
