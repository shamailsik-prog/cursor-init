import { expect, test } from "@playwright/test"

test("internal discovery screen is on the practice nav", async ({ page }) => {
  await page.goto("/practice/internal-discovery")
  await expect(page.getByRole("heading", { name: "Internal precedent discovery" })).toBeVisible()
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Internal discovery" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Compendium" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Research" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
})