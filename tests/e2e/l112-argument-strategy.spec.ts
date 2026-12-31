import { test, expect } from "@playwright/test"

test.describe("Argument strategy practice screen", () => {
  test("renders heading, set picker, build control and verification mark", async ({ page }) => {
    await page.goto("/practice/matters/matter-demo/strategy")
    await expect(page.getByTestId("strategy-heading")).toHaveText("Argument strategy")
    await expect(page.getByTestId("strategy-set")).toBeVisible()
    await expect(page.getByTestId("strategy-build")).toBeVisible()
    await expect(page.getByTestId("strategy-verification")).toContainText("[REQUIRES VERIFICATION]")
    await expect(page.getByRole("link", { name: "Argument strategy" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Arguments" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
    await expect(page.getByTestId("practice-nav").getByRole("link", { name: "Statutes" })).toBeVisible()
    await expect(page.getByTestId("practice-nav").getByRole("link", { name: "Law library" })).toBeVisible()
  })
})
