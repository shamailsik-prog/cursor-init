import { test, expect } from "@playwright/test"

test.describe("Witness cross-exam practice screen", () => {
  test("renders heading, matter field and generate control", async ({ page }) => {
    await page.goto("/practice/witness-cross-exam")
    await expect(page.getByTestId("cross-exam-heading")).toHaveText("Witness cross-exam")
    await expect(page.getByTestId("cross-exam-matter-id")).toBeVisible()
    await expect(page.getByTestId("cross-exam-statement-ids")).toBeVisible()
    await expect(page.getByTestId("cross-exam-record-ids")).toBeVisible()
    await expect(page.getByTestId("cross-exam-facts")).toBeVisible()
    await expect(page.getByTestId("cross-exam-generate")).toBeVisible()
    await expect(page.getByTestId("cross-exam-add-witness")).toBeVisible()
    await expect(page.getByTestId("practice-nav").getByRole("link", { name: "Witness cross-exam" })).toBeVisible()
    await expect(page.getByTestId("practice-nav").getByRole("link", { name: "Statutes" })).toBeVisible()
    await expect(page.getByTestId("practice-nav").getByRole("link", { name: "Knowledge" })).toBeVisible()
    await expect(page.getByTestId("cross-exam-verification")).toContainText("[REQUIRES VERIFICATION]")
  })
})
