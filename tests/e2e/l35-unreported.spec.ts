import { expect, test } from "@playwright/test"

/**
 * L3.5 Unreported judgments screen. Manual paste only. Synthetic emulator data.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

test("unreported screen is on the practice nav, extracts, uploads, searches and downloads", async ({ page }) => {
  await page.goto("/practice/unreported-judgments")
  await expect(page.getByTestId("unreported-heading")).toHaveText("Unreported")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Knowledge" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Unreported" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Court presence" })).toBeVisible()

  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.getByTestId("unreported-title").fill("Synthetic unreported caption")
  await page.getByTestId("unreported-scope").selectOption("firm")
  await page.getByTestId("unreported-text").fill(
    "Ali Khan versus State\nIN THE LAHORE HIGH COURT\nCrl. Appeal No. 12 of 2024\nDated: 31st December, 2024\nCORAM: Hon'ble Mr. Justice Synthetic\nThis synthetic unreported judgment discusses bail under section 497."
  )
  const extracted = page.waitForResponse(
    (res) => res.url().includes("/api/d5/unreported/extractJudgmentMeta") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("unreported-extract").click()
  expect((await extracted).status()).toBe(200)
  await expect(page.getByTestId("unreported-parties")).toHaveValue(/Ali Khan/i)

  const uploaded = page.waitForResponse(
    (res) => res.url().includes("/api/d5/unreported/uploadUnreported") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("unreported-upload").click()
  expect((await uploaded).status()).toBe(200)

  await page.getByTestId("unreported-query").fill("bail")
  const searched = page.waitForResponse(
    (res) => res.url().includes("/api/d5/unreported/searchWithSourceFilter") && res.request().method() === "GET",
    { timeout: 20_000 }
  )
  await page.getByTestId("unreported-search").click()
  expect((await searched).status()).toBe(200)

  const exported = page.waitForResponse(
    (res) => res.url().includes("/api/d5/unreported/exportUnreportedCitation") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("unreported-export").click()
  const exportRes = await exported
  expect(exportRes.status()).toBe(200)
  const body = (await exportRes.json()) as { citation?: string; verification?: string }
  expect(body.citation).toContain("(unreported)")
  expect(body.citation).toContain("[REQUIRES VERIFICATION]")
  expect(body.verification).toBe("[REQUIRES VERIFICATION]")
})
