import { expect, test } from "@playwright/test"

/**
 * Module 20 Compendium screen. Download-only; missing inputs fail closed.
 * Synthetic emulator data only. No court dispatch.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("compendium screen is on the practice nav and generate is download-only", async ({ page }) => {
  await page.goto("/practice/compendium")
  await expect(page.getByTestId("compendium-heading")).toHaveText("Compendium")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Research" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Compendium" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Court presence" })).toBeVisible()
  await expect(page.getByRole("main").getByRole("link", { name: "Research" })).toBeVisible()
  await expect(page.getByTestId("compendium-research-link")).toBeVisible()

  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.getByTestId("compendium-matter").fill("synthetic-matter")
  await page.getByTestId("compendium-note").fill("synthetic-note")
  const generated = page.waitForResponse(
    (res) => res.url().includes("/api/d5/compendium/generateCompendium") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("compendium-generate").click()
  const response = await generated
  expect([400, 404, 401]).toContain(response.status())
  await expect(page.getByTestId("compendium-export-pdf")).toBeVisible()
  await expect(page.getByTestId("compendium-export-docx")).toBeVisible()
  await expect(page.getByText("Not a filing", { exact: false })).toBeVisible()
})
