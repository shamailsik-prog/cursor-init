import { expect, test, type Page } from "@playwright/test"

/**
 * PR306-CI-001: the Next console on one origin calls the real Functions
 * emulator `api` on another. An allowed origin completes the preflight and
 * the POST. A disallowed origin never sends the POST.
 * The harness is `tests/pr306-ci-001.functions-cors.e2e.test.ts`.
 */
const NETWORK_ERROR = "Could not reach P1 Committee Brain."

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set (npm run test:e2e:functions-cors)`)
  return value
}

async function signIn(page: Page, origin: string, email: string, password: string): Promise<void> {
  await page.goto(`${origin}/`)
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
  await page.getByRole("tab", { name: "Committee Brain" }).click()
  await page.locator("#committee-brain-matter").fill("matter-synthetic-e2e")
}

test("allowed console origin completes the functions preflight and POST", async ({ page }) => {
  const functionsOrigin = required("E2E_FUNCTIONS_ORIGIN")
  const pageOrigin = required("E2E_ALLOWED_ORIGIN")
  const email = required("E2E_CONSOLE_EMAIL")
  const password = required("E2E_CONSOLE_PASSWORD")
  const posts: string[] = []
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/platform/brain/committeeBrain")) posts.push(req.url())
  })

  await signIn(page, pageOrigin, email, password)
  await page.getByRole("button", { name: "Call Committee Brain" }).click()
  // Authorization makes this a non-simple request. The page can read the body
  // only after the preflight succeeds. Playwright does not surface that OPTIONS
  // hop; a readable cross-origin response is the proof.
  await expect(page.locator("p.text-destructive")).not.toHaveText(NETWORK_ERROR)
  expect(posts, "browser did not call the functions origin").toHaveLength(1)
  expect(new URL(posts[0]!).origin).toBe(functionsOrigin)
  expect(new URL(posts[0]!).origin).not.toBe(pageOrigin)
})

test("disallowed console origin is blocked before the functions POST", async ({ page }) => {
  const pageOrigin = required("E2E_DISALLOWED_ORIGIN")
  const email = required("E2E_CONSOLE_EMAIL")
  const password = required("E2E_CONSOLE_PASSWORD")
  const echoed: string[] = []
  page.on("response", (res) => {
    if (!res.url().includes("/api/platform/brain/committeeBrain")) return
    const allow = res.headers()["access-control-allow-origin"]
    if (allow) echoed.push(allow)
  })

  await signIn(page, pageOrigin, email, password)
  await page.getByRole("button", { name: "Call Committee Brain" }).click()
  await expect(page.locator("p.text-destructive")).toHaveText(NETWORK_ERROR)
  expect(echoed, "functions reflected the disallowed origin").toEqual([])
})
