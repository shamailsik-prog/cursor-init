import { expect, test, type Locator, type Page } from "@playwright/test"

/**
 * PR307-E-R2-01. A multi-step /ops flow must not keep writing as the user who
 * started it after Switch session or Sign out. User B is in another firm.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set (see scripts/e2e-ops-session-identity.sh)`)
  return value
}

function tokenUid(authorization: string | undefined): string | null {
  if (!authorization?.startsWith("Bearer ")) return null
  const part = authorization.slice("Bearer ".length).split(".")[1]
  if (!part) return null
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as {
      user_id?: unknown
      sub?: unknown
    }
    const uid = json.user_id ?? json.sub
    return typeof uid === "string" && uid !== "" ? uid : null
  } catch {
    return null
  }
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

/** Submit a control the product disables while a flow is busy. */
async function invokeDisabled(control: Locator) {
  await control.evaluate((el: HTMLButtonElement) => {
    el.disabled = false
    if (!el.form) throw new Error("expected a submit control")
    el.form.requestSubmit()
  })
}

async function holdFirstWrite(page: Page): Promise<() => void> {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  await page.route("**/api/**", async (route) => {
    if (!held && route.request().method() === "POST") {
      held = true
      await gate
    }
    await route.continue()
  })
  return release
}

async function startBatchD(page: Page, matterId: string) {
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill(matterId)
  const firstWrite = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/api/d1/matters")
  )
  await page.getByRole("button", { name: /Batch D actions/ }).click()
  await firstWrite
}

test("a multi-step flow does not keep writing as A after a switch to another firm", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const firmA = requiredEnv("E2E_OPS_FIRM_ID")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmA)

  const release = await holdFirstWrite(page)
  await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))

  const switchButton = page.getByRole("button", { name: "Switch session" })
  const signOutButton = page.getByRole("button", { name: "Sign out" })
  await expect(switchButton).toBeDisabled()
  await expect(signOutButton).toBeDisabled()
  await page.getByPlaceholder("session email").fill(requiredEnv("E2E_OPS_EMAIL_B"))
  await page.getByPlaceholder("session password").fill(requiredEnv("E2E_OPS_PASSWORD_B"))
  await invokeDisabled(switchButton)
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
  expect(firmA).not.toBe(firmB)

  const followUp = page
    .waitForRequest((request) => (request.postData() ?? "").includes("record_case_number"), { timeout: 8_000 })
    .then((request) => tokenUid(request.headers().authorization))
    .catch(() => null)
  release()
  const followUpUid = await followUp
  expect(followUpUid).toBeNull()
  await expect(page.getByText("Batch D: record case number source action")).toHaveCount(0)
  await expect(page.getByText("Batch D: create client entity")).toHaveCount(0)
  await expect(page.getByText("Batch D API actions executed")).toHaveCount(0)
  await expect(page.getByText("No calls yet.")).toBeVisible()
})

test("a multi-step flow does not write after sign-out", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const writesAfterSignOut: string[] = []
  let signedOut = false

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)

  const release = await holdFirstWrite(page)
  page.on("request", (request) => {
    if (!signedOut || request.method() !== "POST" || !request.url().includes("/api/")) return
    writesAfterSignOut.push(tokenUid(request.headers().authorization) ?? "none")
  })
  await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))

  const signOutButton = page.getByRole("button", { name: "Sign out" })
  await expect(signOutButton).toBeDisabled()
  signedOut = true
  await invokeDisabled(signOutButton)
  await expect(page.getByText("Signed in")).toHaveCount(0)
  await expect(page.getByPlaceholder("email", { exact: true })).toBeVisible({ timeout: 20_000 })

  release()
  await page.waitForTimeout(2_500)
  expect(writesAfterSignOut, writesAfterSignOut.join("\n")).toEqual([])
  await expect(page.getByText("Batch D: record case number source action")).toHaveCount(0)
  await expect(page.getByText("Batch D: create client entity")).toHaveCount(0)
  await expect(page.getByText("Batch D API actions executed")).toHaveCount(0)
})
