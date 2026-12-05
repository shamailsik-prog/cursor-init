import { expect, test, type Page } from "@playwright/test"

/**
 * E2E-UI-003 follow-up. Two signed-in people, and a switch that overlaps a
 * slow token refresh. A request may leave only when its bearer uid is the
 * uid on screen.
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

async function switchSession(page: Page, email: string, password: string) {
  await page.getByPlaceholder("session email").fill(email)
  await page.getByPlaceholder("session password").fill(password)
  await page.getByRole("button", { name: "Switch session" }).click()
}

function watchIdentity(page: Page, mismatches: string[]) {
  return page.route("**/api/**", async (route) => {
    const request = route.request()
    const shown = (await page.getByTestId("ops-acting-uid").textContent({ timeout: 1_000 }).catch(() => ""))?.trim() ?? ""
    const bearer = tokenUid(request.headers().authorization)
    if (bearer && shown && bearer !== shown) {
      mismatches.push(`${request.method()} ${request.url()} token=${bearer} shown=${shown}`)
    }
    await route.continue()
  })
}

test("actor fields follow the signed-in uid across two sessions", async ({ page }) => {
  test.setTimeout(300_000)
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidA = requiredEnv("E2E_OPS_UID")
  const firmA = requiredEnv("E2E_OPS_FIRM_ID")
  const emailB = requiredEnv("E2E_OPS_EMAIL_B")
  const passwordB = requiredEnv("E2E_OPS_PASSWORD_B")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")

  async function actorFieldsFor(uid: string, firm: string) {
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uid)
    await expect(page.getByTestId("ops-acting-firm")).toContainText(firm)
    await expect(page.getByRole("button", { name: /Dispatch update/ })).toBeEnabled()
    await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill("matter-synthetic")
    await page.locator("label").filter({ hasText: /^packageId/ }).locator("input").fill("package-synthetic")

    const dispatchUpdate = page.waitForRequest(
      (request) => request.method() === "POST" && (request.postData() ?? "").includes("dispatch_update")
    )
    await page.getByRole("button", { name: /Dispatch update/ }).click()
    const clerkRequest = await dispatchUpdate
    expect(clerkRequest.postData() ?? "").toContain(`"actorId":"${uid}"`)

    const dispatchRead = page.waitForRequest(
      (request) => request.method() === "GET" && request.url().includes("view=dispatch")
    )
    await page.getByRole("button", { name: /Read filings dispatch view/ }).click()
    const operatorRequest = await dispatchRead
    expect(operatorRequest.url()).toContain(`userId=${encodeURIComponent(uid)}`)
    return uid
  }

  async function approveUntilDispatch() {
    const dialog = page.getByTestId("second-actor-dialog")
    const dispatch = page.getByRole("button", { name: /Dispatch update/ })
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline) {
      if (await dispatch.isEnabled().catch(() => false)) return
      if (await dialog.isVisible().catch(() => false)) {
        await page.getByTestId("second-actor-email").fill(requiredEnv("E2E_OPS_EMAIL_C"))
        await page.getByTestId("second-actor-password").fill(requiredEnv("E2E_OPS_PASSWORD_C"))
        await page.getByTestId("second-actor-submit").click()
        await expect(dialog).toBeHidden({ timeout: 20_000 })
      } else {
        await page.waitForTimeout(250)
      }
    }
    throw new Error("dual-control prompts did not finish")
  }

  await page.goto("/ops")
  await signIn(page, emailA, passwordA)
  const first = await actorFieldsFor(uidA, firmA)
  const reviewer = page.waitForRequest(
    (request) => (request.postData() ?? "").includes('"secondReviewerId"'),
    { timeout: 120_000 }
  )
  await page.getByRole("button", { name: /Batch F actions/ }).click()
  const approving = approveUntilDispatch()
  const reviewerRequest = await reviewer
  const reviewerBody = reviewerRequest.postData() ?? ""
  expect(reviewerBody).toContain(`"actorId":"${uidA}"`)
  expect(reviewerBody).toContain(`"secondReviewerId":"${requiredEnv("E2E_OPS_UID_C")}"`)
  expect(tokenUid(reviewerRequest.headers().authorization)).toBe(uidA)
  await approving
  await switchSession(page, emailB, passwordB)
  const second = await actorFieldsFor(uidB, firmB)
  expect(first).not.toBe(second)
  expect(firmA).not.toBe(firmB)
})

test("A to B to A with a slow token refresh never sends a mismatched bearer", async ({ page }) => {
  test.setTimeout(180_000)
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidA = requiredEnv("E2E_OPS_UID")
  const firmA = requiredEnv("E2E_OPS_FIRM_ID")
  const emailB = requiredEnv("E2E_OPS_EMAIL_B")
  const passwordB = requiredEnv("E2E_OPS_PASSWORD_B")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")
  const mismatches: string[] = []

  await page.goto("/ops")
  await signIn(page, emailA, passwordA)
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
  await expect(page.getByRole("button", { name: /Read tenancy audit/ })).toBeEnabled()

  let delayedRefreshes = 0
  await page.route("**/securetoken.googleapis.com/**", async (route) => {
    delayedRefreshes += 1
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    await route.continue()
  })
  await watchIdentity(page, mismatches)

  await switchSession(page, emailB, passwordB)
  // The refresh is held. The shown uid and firm stay A's, and the action
  // stays disabled. Painting B before the token, or leaving the button
  // enabled, fails this wait.
  const audit = page.getByRole("button", { name: /Read tenancy audit/ })
  await expect(audit).toBeDisabled()
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmA)
  await audit.click({ timeout: 800 }).catch(() => undefined)
  await switchSession(page, emailA, passwordA)

  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA, { timeout: 20_000 })
  await expect(audit).toBeEnabled({ timeout: 20_000 })
  const settled = page.waitForRequest(
    (request) => request.url().includes("/api/p5/tenancy") && request.url().includes("view=audit")
  )
  await audit.click()
  const settledRequest = await settled
  expect(tokenUid(settledRequest.headers().authorization)).toBe(uidA)
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmA)
  expect(delayedRefreshes).toBeGreaterThan(0)
  expect(mismatches, mismatches.join("\n")).toEqual([])
  expect(uidA).not.toBe(uidB)
  expect(firmA).not.toBe(firmB)
})
