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

/** Hold one POST whose body contains marker. Earlier posts, including confirm_engagement, complete. */
async function holdPost(page: Page, marker: string): Promise<() => void> {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  await page.route("**/api/**", async (route) => {
    const request = route.request()
    if (!held && request.method() === "POST" && (request.postData() ?? "").includes(marker)) {
      held = true
      await gate
    }
    await route.continue()
  })
  return release
}

/**
 * Change the Firebase user while a step is busy. signIn and the Switch button
 * both refuse that, so this does not go through them. The per-call guard is
 * what must stop the next write.
 */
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

async function forceFirebaseSignOut(page: Page) {
  const outcome = await page.evaluate(async () => {
    const bridge = (window as unknown as {
      __sikanderE2eSession?: { signOut: () => Promise<void> }
    }).__sikanderE2eSession
    if (!bridge) return "missing"
    await bridge.signOut()
    return "ok"
  })
  if (outcome !== "ok") throw new Error(`firebase session bridge: ${outcome}`)
}

function postsCarrying(page: Page, uid: string) {
  const found: string[] = []
  let armed = false
  page.on("request", (request) => {
    if (!armed || request.method() !== "POST") return
    const bearer = tokenUid(request.headers().authorization)
    const body = request.postData() ?? ""
    if (bearer === uid || body.includes(uid)) found.push(`${request.url()} bearer=${bearer ?? "none"}`)
  })
  return { arm: () => { armed = true }, found }
}

async function startBatchD(page: Page, matterId: string) {
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill(matterId)
  const firstWrite = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/api/d1/matters")
  )
  await page.getByRole("button", { name: /Batch D actions/ }).click()
  await firstWrite
}

test("a busy flow ignores a programmatic switch", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const firmA = requiredEnv("E2E_OPS_FIRM_ID")

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmA)

  const release = await holdFirstWrite(page)
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    const switchButton = page.getByRole("button", { name: "Switch session" })
    await expect(switchButton).toBeDisabled()
    await page.getByPlaceholder("session email").fill(requiredEnv("E2E_OPS_EMAIL_B"))
    await page.getByPlaceholder("session password").fill(requiredEnv("E2E_OPS_PASSWORD_B"))
    await invokeDisabled(switchButton)
    await expect(page.getByText("A step is still running")).toHaveCount(2)
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
    await expect(page.getByTestId("ops-acting-firm")).toContainText(firmA)
    await expect(page.getByText("Signed in")).toBeVisible()
  } finally {
    release()
  }
})

test("a busy flow ignores a programmatic sign-out", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)

  const release = await holdFirstWrite(page)
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    const signOutButton = page.getByRole("button", { name: "Sign out" })
    await expect(signOutButton).toBeDisabled()
    await invokeDisabled(signOutButton)
    await expect(page.getByText("A step is still running")).toHaveCount(2)
    await expect(page.getByText("Signed in")).toBeVisible()
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
    await expect(page.getByPlaceholder("email", { exact: true })).toHaveCount(0)
  } finally {
    release()
  }
})

test("a forced session change sends no further posts as A", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")
  const carrying = postsCarrying(page, uidA)

  await page.goto("/ops")
  await signIn(page, emailA, passwordA)
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)

  const release = await holdPost(page, "record_case_number")
  const confirm = page.waitForResponse(
    (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("confirm_engagement")
  )
  const held = page.waitForRequest((request) => (request.postData() ?? "").includes("record_case_number"))
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    const confirmResponse = await confirm
    await held
    const switchButton = page.getByRole("button", { name: "Switch session" })
    await expect(switchButton).toBeDisabled()
    await page.getByPlaceholder("session email").fill(requiredEnv("E2E_OPS_EMAIL_B"))
    await page.getByPlaceholder("session password").fill(requiredEnv("E2E_OPS_PASSWORD_B"))
    await invokeDisabled(switchButton)
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
    await forceFirebaseUser(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
    await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
    await expect(page.getByText("Step cancelled")).toHaveCount(0)
    carrying.arm()
    const recorded = page.waitForResponse(
      (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("record_case_number")
    )
    release()
    const recordResponse = await recorded
    await page.waitForTimeout(2_500)
    expect(carrying.found, carrying.found.join("\n")).toEqual([])

    await expect(page.getByRole("button", { name: "Switch session" })).toBeEnabled({ timeout: 20_000 })
    await page.getByPlaceholder("session email").fill(emailA)
    await page.getByPlaceholder("session password").fill(passwordA)
    await page.getByRole("button", { name: "Switch session" }).click()
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA, { timeout: 20_000 })
    await expect(
      page.getByText(
        `at least 2 calls sent: confirm_engagement ${confirmResponse.status()}, record_case_number ${recordResponse.status()}`
      )
    ).toBeVisible()
    await expect(page.getByText("The server audit log is the authoritative record.")).toBeVisible()
  } finally {
    release()
  }
})

test("a forced sign-out sends no further posts as A", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")
  const carrying = postsCarrying(page, uidA)

  await page.goto("/ops")
  await signIn(page, emailA, passwordA)

  const release = await holdPost(page, "record_case_number")
  const confirm = page.waitForResponse(
    (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("confirm_engagement")
  )
  const held = page.waitForRequest((request) => (request.postData() ?? "").includes("record_case_number"))
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    const confirmResponse = await confirm
    await held
    const signOutButton = page.getByRole("button", { name: "Sign out" })
    await expect(signOutButton).toBeDisabled()
    await invokeDisabled(signOutButton)
    await expect(page.getByText("Signed in")).toBeVisible()
    await forceFirebaseSignOut(page)
    await expect(page.getByText("Signed in")).toHaveCount(0)
    await expect(page.getByText("Step cancelled")).toHaveCount(0)
    carrying.arm()
    const recorded = page.waitForResponse(
      (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("record_case_number")
    )
    release()
    const recordResponse = await recorded
    await page.waitForTimeout(2_500)
    expect(carrying.found, carrying.found.join("\n")).toEqual([])

    await signIn(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
    await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
    await expect(page.getByText("Step cancelled")).toHaveCount(0)

    await page.getByRole("button", { name: "Sign out" }).click()
    await signIn(page, emailA, passwordA)
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA, { timeout: 20_000 })
    await expect(
      page.getByText(
        `at least 2 calls sent: confirm_engagement ${confirmResponse.status()}, record_case_number ${recordResponse.status()}`
      )
    ).toBeVisible()
    await expect(page.getByText("The server audit log is the authoritative record.")).toBeVisible()
  } finally {
    release()
  }
})

test("a confirm response that lands after the switch is on A's notice", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const emailA = requiredEnv("E2E_CONSOLE_EMAIL")
  const passwordA = requiredEnv("E2E_CONSOLE_PASSWORD")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")
  const carrying = postsCarrying(page, uidA)

  await page.goto("/ops")
  await signIn(page, emailA, passwordA)
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)

  const release = await holdPost(page, "confirm_engagement")
  const held = page.waitForRequest((request) => (request.postData() ?? "").includes("confirm_engagement"))
  const confirm = page.waitForResponse(
    (response) => response.request().method() === "POST" && (response.request().postData() ?? "").includes("confirm_engagement")
  )
  try {
    await startBatchD(page, requiredEnv("E2E_OPS_MATTER_ID"))
    await held
    await forceFirebaseUser(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
    await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
    await expect(page.getByText("Step cancelled")).toHaveCount(0)
    carrying.arm()
    release()
    const confirmResponse = await confirm
    await page.waitForTimeout(2_500)
    expect(carrying.found, carrying.found.join("\n")).toEqual([])

    await expect(page.getByRole("button", { name: "Switch session" })).toBeEnabled({ timeout: 20_000 })
    await page.getByPlaceholder("session email").fill(emailA)
    await page.getByPlaceholder("session password").fill(passwordA)
    await page.getByRole("button", { name: "Switch session" }).click()
    await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA, { timeout: 20_000 })
    await expect(
      page.getByText(`at least 1 calls sent: confirm_engagement ${confirmResponse.status()}`)
    ).toBeVisible()
    await expect(page.getByText("The server audit log is the authoritative record.")).toBeVisible()
    await expect(page.getByText("record_case_number")).toHaveCount(0)
  } finally {
    release()
  }
})

const A_CLIENT = "A-SCOPED-CLIENT"
const A_MATTER = "A-SCOPED-MATTER"
const A_CASE = "A-SCOPED-CASE-9f3"

function scopedField(page: Page, label: RegExp) {
  return page.locator("label").filter({ hasText: label }).locator("input")
}

async function leaveATrace(page: Page) {
  await scopedField(page, /^Client id/).fill(A_CLIENT)
  await scopedField(page, /^matterId/).fill(A_MATTER)
  await scopedField(page, /Case number raw/).fill(A_CASE)
  await page.getByRole("button", { name: /Read tenancy audit/ }).click()
  await expect(page.getByText("Tenancy audit read")).toBeVisible({ timeout: 30_000 })
  await expect(scopedField(page, /^matterId/)).toHaveValue(A_MATTER)
  await expect(page.getByRole("button", { name: "Switch session" })).toBeEnabled()
}

async function expectNoTraceOfA(page: Page, uidA: string) {
  await expect(page.getByText("Tenancy audit read")).toHaveCount(0)
  await expect(page.getByText(uidA)).toHaveCount(0)
  await expect(page.getByText(A_CLIENT)).toHaveCount(0)
  await expect(page.getByText(A_MATTER)).toHaveCount(0)
  await expect(page.getByText(A_CASE)).toHaveCount(0)
}

test("switching to another firm clears A's logs and ids", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const firmA = requiredEnv("E2E_OPS_FIRM_ID")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidA)
  await leaveATrace(page)

  await page.getByPlaceholder("session email").fill(requiredEnv("E2E_OPS_EMAIL_B"))
  await page.getByPlaceholder("session password").fill(requiredEnv("E2E_OPS_PASSWORD_B"))
  await page.getByRole("button", { name: "Switch session" }).click()
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
  expect(firmA).not.toBe(firmB)

  await expectNoTraceOfA(page, uidA)
  await expect(page.getByText("No calls yet.")).toBeVisible()
  await expect(scopedField(page, /^Client id/)).toHaveValue("")
  await expect(scopedField(page, /^matterId/)).toHaveValue("")
  await expect(scopedField(page, /Case number raw/)).toHaveValue("CP 1234")
})

test("sign-out clears A's logs and ids before the next session", async ({ page }) => {
  test.setTimeout(180_000)
  const uidA = requiredEnv("E2E_OPS_UID")
  const uidB = requiredEnv("E2E_OPS_UID_B")
  const firmB = requiredEnv("E2E_OPS_FIRM_ID_B")

  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await leaveATrace(page)

  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByText("Signed in")).toHaveCount(0)
  await expect(page.getByTestId("ops-sign-in-required")).toBeVisible()
  await expectNoTraceOfA(page, uidA)

  await signIn(page, requiredEnv("E2E_OPS_EMAIL_B"), requiredEnv("E2E_OPS_PASSWORD_B"))
  await expect(page.getByTestId("ops-acting-uid")).toHaveText(uidB, { timeout: 20_000 })
  await expect(page.getByTestId("ops-acting-firm")).toContainText(firmB)
  await expectNoTraceOfA(page, uidA)
  await expect(page.getByText("No calls yet.")).toBeVisible()
  await expect(scopedField(page, /^Client id/)).toHaveValue("")
  await expect(scopedField(page, /^matterId/)).toHaveValue("")
  await expect(scopedField(page, /Case number raw/)).toHaveValue("CP 1234")
})
