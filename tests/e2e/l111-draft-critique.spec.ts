import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"

/**
 * L11.1 draft critique screen. Synthetic emulator data only.
 */

test.setTimeout(180_000)

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

const email = () => requiredEnv("E2E_LAWYER_EMAIL")
const password = () => requiredEnv("E2E_LAWYER_PASSWORD")
const uid2 = () => requiredEnv("E2E_LAWYER_2_UID")
const firmId = () => requiredEnv("E2E_LAWYER_FIRM")
const functionsBase = () => requiredEnv("E2E_FUNCTIONS_BASE")

let sequence = 0

function uniquePhone(): string {
  sequence += 1
  const n = (Date.now() + sequence * 97) % 900000000
  return `03${String(100000000 + n).slice(0, 9)}`
}

async function idToken(): Promise<string> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:19099"
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email(), password: password(), returnSecureToken: true }),
    }
  )
  if (!res.ok) throw new Error(`auth emulator sign-in failed with ${res.status}`)
  const json = (await res.json()) as { idToken?: string }
  if (!json.idToken) throw new Error("auth emulator sign-in returned no token")
  return json.idToken
}

async function postFunctions(token: string, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${functionsBase()}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Firm-Id": firmId(),
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(body),
  })
  const json = (await res.json()) as Record<string, unknown>
  if (!res.ok) throw new Error(`${path} failed with ${res.status}`)
  return json
}

async function seedMatter(token: string): Promise<string> {
  const name = `Crit${randomUUID().replaceAll("-", "").slice(0, 8)}`
  const client = await postFunctions(token, "/api/d1/client/registerClient", {
    name,
    type: "individual",
    primaryMobile: uniquePhone(),
    classification: "internal",
  })
  const check = await postFunctions(token, "/api/d1/conflict/runConflictCheck", {
    client: { clientId: client.clientId },
    opposingParties: [{ name: `Other${randomUUID().replaceAll("-", "").slice(0, 8)}` }],
  })
  if (check.result !== "CLEAR") throw new Error(`seeded conflict check was ${String(check.result)}`)
  const matter = await postFunctions(token, "/api/d1/matter/openMatter", {
    conflictCheckId: check.checkId,
    title: `Synthetic critique matter ${name}`,
    courtId: "SHC",
    classification: "internal",
    memberUserIds: [uid2()],
  })
  return String(matter.matterId)
}

test("draft critique screen is on the practice nav and critiques pasted text", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedMatter(token)
  await page.goto("/practice/draft-critique")
  await expect(page.getByTestId("draft-critique-heading")).toHaveText("Draft critique")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Draft critique" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Knowledge" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Style profile" })).toBeVisible()

  await page.getByPlaceholder("email").fill(email())
  await page.getByPlaceholder("password").fill(password())
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.getByTestId("draft-critique-matter").fill(matterId)
  await page.getByTestId("draft-critique-kind").selectOption("paste")
  await page.getByTestId("draft-critique-classification").selectOption("internal")
  await page.getByTestId("draft-critique-text").fill("That the petitioner seeks synthetic relief on 01.02.2024 under Annexure A.")
  const pending = page.waitForResponse(
    (res) => res.url().includes("/api/d4/draft-critique/reviewDraft") && res.request().method() === "POST"
  )
  await page.getByTestId("draft-critique-run").click()
  const response = await pending
  expect(response.status()).toBe(200)
  await expect(page.getByTestId("draft-critique-result")).toBeVisible()
  await expect(page.getByTestId("draft-critique-readiness")).toContainText("Readiness:")
  await expect(page.getByTestId("draft-critique-gaps")).toBeVisible()
})
