import { expect, test } from "@playwright/test"

/**
 * Module 19 — matter arguments screen smoke (UI shell; API exercised in emulator suites).
 */
test.describe("arguments workspace", () => {
  test("matter arguments page exposes note field and generate control", async ({ page }) => {
    await page.goto("/practice/matters/synthetic-matter/arguments?noteId=demo-note")
    await expect(page.getByRole("heading", { name: /Arguments & counter-arguments/i })).toBeVisible()
    await expect(page.getByTestId("arguments-note-id")).toHaveValue("demo-note")
    await expect(page.getByTestId("arguments-generate-main")).toBeVisible()
    await expect(page.getByRole("link", { name: "Arguments" })).toBeVisible()
  })
})