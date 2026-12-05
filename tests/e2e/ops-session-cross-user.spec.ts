import { expect, test, type Page } from "@playwright/test"

/**
 * E-R5-02. C3: a cancellation notice is keyed by uid, generation, and run id.
 * C6: a flow hold is a set of tokens, so one user's release does not clear
 * another user's in-flight step, and a remount does not drop the hold.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set (see scripts/e2e-ops-session-identity.sh)`)
  return value
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

async function forceFirebaseUser(page: Page, email: string, password: string) {
  const outcome = await page.evaluate(async ({ email, password }) => {
    const bridge = (window as unknown as {
      __sikanderE2eSession?: { signIn: (email: string, password: string) => Promise<unknown> }
    }).__sikanderE2eSession
    if (!bridge) return "missing"
    await bridge.signIn(email, password)
    return "ok"
  }, { email, password })
  if (outcome !== "ok") throw new Error(`firebase session bridge: ${outcome}`)
}

async function startBatchD(page: Page, matterId: string) {
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill(matterId)
  const firstWrite = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/api/d1/matters")
  )
  await page.getByRole("button", { name: /Batch D actions/ }).click()
  await firstWrite
}

test("C3 a cross-user cancellation notice does not name the other user's op", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  let releaseA = () => {}
  let releaseB = () => {}
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve
  })
  const gateB = new Promise<void>((resolve) => {
    releaseB = resolve
  })
  let heldA = false
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    if (!heldA && request.method() === "POST" && (request.postData() ?? "").includes("record_case_number")) {
      heldA = true
      await gateA
    }
    if (request.method() === "GET" && request.url().includes("view=audit")) await gateB
    await route.continue()
  })
  await page.goto("/ops")
  await signIn(page, emailA, passwordA)
  const confirm = page.waitForResponse(
    (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("confirm_engagement")
  )
  const heldRequest = page.waitForRequest((request) => (request.postData() ?? "").includes("record_case_number"))
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    await confirm
    await heldRequest
    await page.evaluate((uid: string) => {
      const bridge = (window as unknown as { __sikanderE2eSession?: { collideRun?: (foreignUid: string) => boolean } }).__sikanderE2eSession
      if (!bridge?.collideRun || bridge.collideRun(uid) !== true) throw new Error("run id collision was not armed")
    }, uidB)
    await forceFirebaseUser(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
    await expect(page.getByText("Step cancelled")).toHaveCount(0)
    const auditSent = page.waitForRequest(
      (request) => request.method() === "GET" && request.url().includes("view=audit")
    )
    await page.getByRole("button", { name: /Read tenancy audit/ }).click()
    await auditSent
    const recorded = page.waitForResponse(
      (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("record_case_number")
    )
    releaseA()
    await recorded
    await page.waitForTimeout(1_500)
    releaseB()
    await expect(page.getByRole("button", { name: "Switch session" })).toBeEnabled({ timeout: 20_000 })
    await page.getByPlaceholder("session email").fill(emailA)
    await page.getByPlaceholder("session password").fill(passwordA)
    await page.getByRole("button", { name: "Switch session" }).click()
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA, { timeout: 20_000 })
    const notice = page.getByText("Step cancelled")
    await expect(notice).toBeVisible()
    await expect(notice).toContainText("record_case_number")
    await expect(notice).not.toContainText("Tenancy audit read")
    await expect(notice).not.toContainText("foreign-colliding-op")
  } finally {
    releaseA()
    releaseB()
  }
})

test("C6 a cross-user switch keeps the flow hold", async ({ page }) => {
  test.setTimeout(180_000)
  const uidB = requiredEnv("E2E_OPS_UID_B")
  let releaseA = () => {}
  let releaseB = () => {}
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve
  })
  const gateB = new Promise<void>((resolve) => {
    releaseB = resolve
  })
  let heldA = false
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    const body = request.postData() ?? ""
    if (!heldA && request.method() === "POST" && body.includes("record_case_number")) {
      heldA = true
      await gateA
    }
    if (request.method() === "GET" && request.url().includes("view=audit")) {
      await gateB
    }
    await route.continue()
  })
  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  const held = page.waitForRequest((request) => (request.postData() ?? "").includes("record_case_number"))
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    await held
    await forceFirebaseUser(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
    const switchButton = page.getByRole("button", { name: "Switch session" })
    const signOutButton = page.getByRole("button", { name: "Sign out" })
    await expect(switchButton).toBeDisabled()
    await expect(signOutButton).toBeDisabled()
    const auditSent = page.waitForRequest(
      (request) => request.method() === "GET" && request.url().includes("view=audit")
    )
    await page.getByRole("button", { name: /Read tenancy audit/ }).click()
    await auditSent
    const responseA = page.waitForResponse(
      (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("record_case_number")
    )
    releaseA()
    await responseA
    await expect(switchButton).toBeDisabled()
    await expect(signOutButton).toBeDisabled()
    releaseB()
    await expect(switchButton).toBeEnabled({ timeout: 20_000 })
  } finally {
    releaseA()
    releaseB()
  }
})
