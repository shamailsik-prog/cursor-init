import { expect, test } from "@playwright/test"

/**
 * Module 21 screen against the lawyer-journey emulators. The journey clears the
 * corpus reader URL, so a signed-in search fails closed as corpus_unavailable.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("citation viewer signs in, searches, and fails closed without a corpus", async ({ page }) => {
  await page.goto("/practice/library/citations")
  await expect(page.getByTestId("citation-heading")).toHaveText("Citation viewer")
  await expect(page.getByTestId("citation-sign-in")).toBeVisible()
  await expect(page.getByTestId("citation-reporters")).toContainText("PLD")
  await expect(page.getByTestId("citation-reporters")).toContainText("YLR")

  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
  await expect(page.getByTestId("citation-sign-in")).toHaveCount(0)

  await page.getByTestId("citation-search-input").fill("2099 SCMR")
  await page.getByRole("button", { name: "Search" }).click()
  await expect(page.getByTestId("outcome-searchCitations")).toContainText("corpus_unavailable")
  await expect(page.getByTestId("citation-search-next")).toHaveCount(0)
})
