import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

/**
 * Module 12 Ghost Writer. Generate-draft on the existing drafts screen, through the
 * Functions route. Template fallback (no provider key). Synthetic emulator data only.
 * Never files and never sends.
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

function tokenName(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 10)}`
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
  if (!res.ok) {
    const code =
      typeof json.error === "object" && json.error && "code" in json.error
        ? String((json.error as { code: unknown }).code)
        : "unspecified"
    throw new Error(`${path} failed with ${res.status} ${code}`)
  }
  return json
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/")
  await page.getByPlaceholder("email").fill(email())
  await page.getByPlaceholder("password").fill(password())
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

async function seedMatter(token: string): Promise<string> {
  const name = tokenName("Kestrel")
  const created = await postFunctions(token, "/api/d1/client/registerClient", {
    name,
    type: "individual",
    primaryMobile: uniquePhone(),
    classification: "internal",
  })
  const check = await postFunctions(token, "/api/d1/conflict/runConflictCheck", {
    client: { clientId: String(created.clientId) },
    opposingParties: [{ name: tokenName("Vulture") }],
  })
  if (check.result !== "CLEAR") throw new Error(`seeded conflict check was ${String(check.result)}`)
  const matter = await postFunctions(token, "/api/d1/matter/openMatter", {
    conflictCheckId: String(check.checkId),
    title: `Synthetic matter ${tokenName("M")}`,
    courtId: "SHC",
    classification: "internal",
    memberUserIds: [uid2()],
  })
  return String(matter.matterId)
}

test("generate draft writes a new AI version that requires human review and is not filed", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/drafting/listDrafts") && res.request().method() === "GET",
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/drafts`)
  await listed
  await expect(page.getByRole("heading", { name: "Generate draft" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Generate draft" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Court presence" })).toBeVisible()
  await page.getByTestId("generate-family").selectOption("memo")
  await page.getByTestId("generate-facts").fill("Demand made on 2 January 2099.")
  await page.getByTestId("generate-pins").fill("PLD 2099 SC 1 | p. 12")
  const generated = page.waitForResponse(
    (res) => res.url().includes("/api/d4/ghostwriter/generateDraft") && res.request().method() === "POST",
    { timeout: 30_000 }
  )
  await page.getByTestId("generate-draft-submit").click()
  const response = await generated
  expect(response.status()).toBe(200)
  const json = (await response.json()) as {
    draft?: { draftId?: string }
    origin?: string
    requiresHumanReview?: boolean
    neverAutoFiled?: boolean
    body?: string
  }
  expect(json.origin).toBe("ai")
  expect(json.requiresHumanReview).toBe(true)
  expect(json.neverAutoFiled).toBe(true)
  expect(json.body).toContain("Human review is required")
  expect(json.body).toContain("PLD 2099 SC 1")
  expect(json.body?.toLowerCase()).not.toContain("whatsapp")
  await expect(page.getByTestId("outcome-generateDraft")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByTestId("human-review-banner")).toBeVisible()
  await expect(page.getByTestId("generate-draft-id")).toHaveText(json.draft?.draftId ?? "missing")
})
