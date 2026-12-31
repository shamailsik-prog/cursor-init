import { test, expect } from "@playwright/test"

test.describe("Style profile practice screen", () => {
  test("renders heading and draft id field", async ({ page }) => {
    await page.goto("/practice/style-profile")
    await expect(page.getByTestId("style-profile-heading")).toHaveText("Style profile")
    await expect(page.getByTestId("style-draft-ids")).toBeVisible()
    await expect(page.getByTestId("style-ingest")).toBeVisible()
  })
})