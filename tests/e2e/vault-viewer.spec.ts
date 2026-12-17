import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

/**
 * Matter vault: list, embedded stream, a new version, labels, and a firm-only share.
 * Synthetic emulator data. No public file URL.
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
  for (let attempt = 0; attempt < 3; attempt += 1) {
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
    if (res.status === 429 && attempt < 2) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "2")
      const seconds = Number.isFinite(retryAfter) ? Math.min(Math.max(retryAfter, 1), 65) : 2
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
      continue
    }
    const json = (await res.json()) as Record<string, unknown>
    if (!res.ok) throw new Error(`${path} failed with ${res.status}`)
    return json
  }
  throw new Error(`${path} failed with 429`)
}

async function seedMatter(token: string): Promise<string> {
  const name = `Kestrel${randomUUID().replaceAll("-", "").slice(0, 8)}`
  const client = await postFunctions(token, "/api/d1/client/registerClient", {
    name,
    type: "individual",
    primaryMobile: uniquePhone(),
    classification: "internal",
  })
  const check = await postFunctions(token, "/api/d1/conflict/runConflictCheck", {
    client: { clientId: client.clientId },
    opposingParties: [{ name: `Vulture${randomUUID().replaceAll("-", "").slice(0, 8)}` }],
  })
  if (check.result !== "CLEAR") throw new Error(`seeded conflict check was ${String(check.result)}`)
  const matter = await postFunctions(token, "/api/d1/matter/openMatter", {
    conflictCheckId: check.checkId,
    title: `Synthetic vault matter ${name}`,
    courtId: "SHC",
    classification: "internal",
    memberUserIds: [uid2()],
  })
  return String(matter.matterId)
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/")
  await page.getByPlaceholder("email").fill(email())
  await page.getByPlaceholder("password").fill(password())
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

test("vault screen streams a file, saves a version, and shares inside the firm", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedMatter(token)
  const payload = `Synthetic vault memo ${randomUUID()}`
  const revised = `Revised vault memo ${randomUUID()}`
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/documents`)
  await page.getByLabel("Document file").setInputFiles({
    name: "memo.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(payload),
  })
  const uploaded = page.waitForResponse((res) => res.url().includes("/api/d1/documents") && res.request().method() === "POST")
  await page.getByRole("button", { name: "Upload document" }).click()
  const upload = await uploaded
  expect(upload.status()).toBe(200)
  const json = (await upload.json()) as { result?: { doc?: { id?: string } } }
  const documentId = json.result?.doc?.id
  expect(documentId).toBeTruthy()

  await expect(page.getByTestId("ocr-panel")).toBeVisible()
  await expect(page.getByTestId("ocr-status")).toBeVisible()
  await expect(page.getByTestId("ocr-review-list")).toBeVisible()
  const ocrText = page.waitForResponse((res) => res.url().includes("/api/d3/ocr/getOcrText") && res.status() === 200)
  await page.getByRole("button", { name: "View OCR text" }).click()
  await ocrText
  await expect(page.getByTestId("ocr-text")).toBeVisible()
  const rerun = page.waitForResponse((res) => res.url().includes("/api/d3/ocr/reprocessOcr") && res.status() === 200)
  await page.getByRole("button", { name: "Re-run OCR" }).click()
  expect((await rerun).status()).toBe(200)
  await expect(page.getByTestId("ocr-status")).toContainText(/queued|running|done|failed|blocked|none/)

  await page.goto(`/practice/matters/${matterId}/vault`)
  await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
  await expect(page.getByTestId("ocr-panel")).toBeVisible()
  await expect(page.getByTestId("ocr-review-list")).toBeVisible()
  const opened = page.waitForResponse((res) => res.url().includes("/api/d3/vault/getVaultRecord") && res.ok())
  const streamed = page.waitForResponse(
    (res) => res.url().includes("/api/d1/documents") && res.url().includes("stream=true") && res.status() === 200
  )
  await page.getByRole("button", { name: documentId! }).click()
  await opened
  await expect(page.getByRole("button", { name: "View OCR text" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Re-run OCR" })).toBeVisible()
  const stream = await streamed
  const streamJson = (await stream.json()) as { contentBase64?: string; storagePath?: string }
  expect(streamJson.storagePath).toBeUndefined()
  expect(JSON.stringify(streamJson)).not.toMatch(/https?:\/\//)
  expect(Buffer.from(streamJson.contentBase64 ?? "", "base64").toString("utf8")).toBe(payload)
  const viewer = page.getByTestId("vault-viewer")
  await expect(viewer).toContainText(payload)
  const src = await viewer.getAttribute("src")
  expect(src === null || src.startsWith("blob:")).toBe(true)
  await expect(viewer).not.toContainText("https://")

  await page.getByLabel("New version text").fill(revised)
  const saved = page.waitForResponse((res) => res.url().includes("/api/d3/vault/saveVersion"))
  const reloaded = page.waitForResponse((res) => res.url().includes("/api/d3/vault/getVaultRecord") && res.ok())
  await page.getByRole("button", { name: "Save new version" }).click()
  const savedResponse = await saved
  expect(savedResponse.status(), await savedResponse.text()).toBe(200)
  await reloaded
  await expect(page.getByTestId("vault-versions")).toContainText("Version 2")
  await expect(page.getByTestId("vault-history")).toContainText("vault.version")
  const versionStream = page.waitForResponse(
    (res) => res.url().includes("stream=true") && res.url().includes("versionId=") && res.status() === 200
  )
  await page.getByRole("button", { name: "Version 2" }).click()
  const versionJson = (await (await versionStream).json()) as { contentBase64?: string }
  expect(Buffer.from(versionJson.contentBase64 ?? "", "base64").toString("utf8")).toBe(revised)
  await expect(viewer).toContainText(revised)
  const originalStream = page.waitForResponse(
    (res) => res.url().includes("stream=true") && !res.url().includes("versionId=") && res.status() === 200
  )
  await page.getByRole("button", { name: "Original" }).click()
  const originalJson = (await (await originalStream).json()) as { contentBase64?: string }
  expect(Buffer.from(originalJson.contentBase64 ?? "", "base64").toString("utf8")).toBe(payload)
  await expect(viewer).toContainText(payload)
  await expect(viewer).not.toContainText(revised)

  await page.getByTestId("share-user").fill(uid2())
  const shared = page.waitForResponse((res) => res.url().includes("/api/d3/vault/shareDocument") && res.ok())
  await page.getByRole("button", { name: "Share in firm" }).click()
  await shared
  await expect(page.getByTestId("vault-shares")).toContainText(uid2())

  await page.getByLabel("Labels").fill("exhibit")
  const labelled = page.waitForResponse((res) => res.url().includes("/api/d3/vault/setDocumentLabels") && res.ok())
  await page.getByRole("button", { name: "Save labels" }).click()
  await labelled
  await expect(page.getByTestId("vault-meta")).toContainText("exhibit")
  await expect(page.getByTestId("vault-history")).toContainText("vault.share")
})
