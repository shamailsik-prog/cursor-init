import { expect, test } from "@playwright/test"

/**
 * Module 22 Statutes Viewer. Asserts the screen is wired to the Functions library routes and that
 * a missing corpus is shown as missing — never as invented statute text. Synthetic emulator data only.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

async function signIn(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/")
  await page.getByPlaceholder("email").fill(requiredEnv("E2E_LAWYER_EMAIL"))
  await page.getByPlaceholder("password").fill(requiredEnv("E2E_LAWYER_PASSWORD"))
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

test("statutes viewer searches the corpus route and does not invent text when the corpus is down", async ({ page }) => {
  await signIn(page)
  const search = page.waitForResponse(
    (res) => res.url().includes("/api/d5/library/searchStatutes") && res.request().method() === "GET",
    { timeout: 20_000 }
  )
  await page.goto("/practice/statutes")
  await expect(page.getByRole("heading", { name: "Statutes" })).toBeVisible()
  await expect(page.getByTestId("statutes-jurisdiction")).toBeVisible()
  await page.getByTestId("statutes-act-query").fill("Synthetic Penal")
  await page.getByTestId("statutes-section-query").fill("489-F")
  await page.getByRole("button", { name: "Search statutes" }).click()
  const response = await search
  expect([200, 503]).toContain(response.status())
  const json = (await response.json()) as { items?: unknown; error?: { code?: string } }
  if (response.status() === 503) {
    expect(json.error?.code).toBe("corpus_unavailable")
    await expect(page.getByTestId("statutes-corpus-unavailable")).toBeVisible()
    await expect(page.getByTestId("statute-section-text")).toHaveCount(0)
  } else {
    expect(Array.isArray(json.items)).toBe(true)
  }
  await expect(page.locator("body")).not.toContainText("Whoever dishonestly issues a cheque")
})
