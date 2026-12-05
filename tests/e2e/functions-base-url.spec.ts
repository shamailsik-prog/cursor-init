import { expect, test } from "@playwright/test"

/**
 * E2E-UI-001: a production `next start` client must send Committee Brain to the
 * Functions origin baked in at `next build`, not to the Next page origin.
 * The harness (`tests/e2e-ui-001.functions-base-url.bundle.test.ts`) builds
 * with NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL and starts the stub.
 */
test("Committee Brain browser request uses the inlined Functions origin", async ({ page }) => {
  const functionsOrigin = process.env.E2E_FUNCTIONS_ORIGIN
  const email = process.env.E2E_CONSOLE_EMAIL
  const password = process.env.E2E_CONSOLE_PASSWORD
  if (!functionsOrigin || !email || !password) {
    throw new Error(
      "E2E_FUNCTIONS_ORIGIN, E2E_CONSOLE_EMAIL and E2E_CONSOLE_PASSWORD must be set (npm run test:e2e:functions-base-url)"
    )
  }

  await page.goto("/")
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.getByRole("tab", { name: "Committee Brain" }).click()
  await page.locator("#committee-brain-matter").fill("matter-synthetic-e2e")
  const requestPromise = page.waitForRequest((req) =>
    req.url().includes("/api/platform/brain/committeeBrain")
  )
  await page.getByRole("button", { name: "Call Committee Brain" }).click()
  const request = await requestPromise
  expect(new URL(request.url()).origin).toBe(functionsOrigin)
})
