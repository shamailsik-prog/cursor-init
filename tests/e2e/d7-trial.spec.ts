import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

/**
 * D7 Trial Case Analyzer screen. Existing matter documents only. Synthetic emulator data.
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
  const name = `Trial${randomUUID().replaceAll("-", "").slice(0, 8)}`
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
    title: `Synthetic trial matter ${name}`,
    courtId: "SHC",
    classification: "internal",
    memberUserIds: [uid2()],
  })
  return String(matter.matterId)
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/practice")
  await page.getByPlaceholder("email").fill(email())
  await page.getByPlaceholder("password").fill(password())
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

test("trial brief screen selects a matter document and builds a grounded brief", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedMatter(token)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/documents`)
  await page.getByLabel("Document file").setInputFiles({
    name: "plaint.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("The plaintiff filed the plaint on 2024-01-10.\nThe court ordered notice on 2024-02-01.\n"),
  })
  const uploaded = page.waitForResponse((res) => res.url().includes("/api/d1/documents") && res.request().method() === "POST")
  await page.getByRole("button", { name: "Upload document" }).click()
  const upload = await uploaded
  expect(upload.status()).toBe(200)
  const json = (await upload.json()) as { result?: { doc?: { id?: string } } }
  const documentId = json.result?.doc?.id
  expect(documentId).toBeTruthy()

  await page.goto(`/practice/matters/${matterId}/trial`)
  await expect(page.getByTestId("trial-heading")).toHaveText("Trial brief")
  await expect(page.getByRole("link", { name: "Trial brief" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Index" })).toBeVisible()
  await expect(page.getByTestId(`trial-select-${documentId}`)).toBeVisible({ timeout: 20_000 })
  await page.getByTestId(`trial-select-${documentId}`).check()
  await page.getByTestId(`trial-transcription-${documentId}`).fill(
    "The plaintiff filed the plaint on 2024-01-10.\nThe court ordered notice on 2024-02-01.\n"
  )
  await page.getByTestId(`trial-page-${documentId}`).fill("1")

  const built = page.waitForResponse(
    (res) => res.url().includes("/api/d7/trial/ingestTrialFile") && res.request().method() === "POST",
    { timeout: 20_000 }
  )
  await page.getByTestId("trial-ingest").click()
  const response = await built
  expect(response.status()).toBe(200)
  const body = (await response.json()) as { status?: string; filed?: boolean; transmitted?: boolean; groundedOnly?: boolean }
  expect(body.status).toBe("fresh")
  expect(body.filed).toBe(false)
  expect(body.transmitted).toBe(false)
  expect(body.groundedOnly).toBe(true)
  await expect(page.getByTestId("trial-brief")).toBeVisible()
  await expect(page.getByTestId("trial-chronology")).toContainText("2024-01-10")
  await expect(page.getByTestId("trial-assessment")).toContainText("No confidence percentage")
})
