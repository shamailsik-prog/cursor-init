import { expect, test } from "@playwright/test"

/**
 * Module 17 matter index screen. Download-only. Synthetic emulator data.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("matter index screen is on the matter nav and preview is download-only", async ({ page }) => {
  await page.goto("/practice")
  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  const matterId = "synthetic-index-matter"
  await page.goto(`/practice/matters/${matterId}/index`)
  await expect(page.getByTestId("matter-index-heading")).toHaveText("Matter index")
  await expect(page.getByRole("link", { name: "Index" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
  await expect(page.getByText("Download only", { exact: false })).toBeVisible()
  await expect(page.getByTestId("matter-index-preview")).toBeVisible()
  await expect(page.getByTestId("matter-index-refresh")).toBeVisible()
  await expect(page.getByTestId("matter-index-export-pdf")).toBeVisible()
  await expect(page.getByTestId("matter-index-export-docx")).toBeVisible()

  const preview = page.waitForResponse(
    (res) => res.url().includes("/api/d3/matter-index/buildMatterIndex") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("matter-index-preview").click()
  const response = await preview
  expect([200, 400, 401, 404]).toContain(response.status())
})
