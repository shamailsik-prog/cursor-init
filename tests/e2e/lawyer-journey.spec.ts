import { randomUUID } from "node:crypto"
import { deflateRawSync } from "node:zlib"
import { expect, test, type Page } from "@playwright/test"

/**
 * E2E-UI-R2-04: one screen per lawyer-journey step, plus one chained run.
 * Asserts the HTTP result, not only that a page painted.
 * Synthetic emulator data only. No court dispatch.
 */

const TYPE_ID = "constitutional_petition_199"
const DRAFT_TITLE = "Synthetic petition for review"
const DRAFT_BODY =
  "The petitioner asks the court to set the impugned order aside and to restore the earlier position."
const REVIEW_EVIDENCE = "Reviewed against the synthetic file by the partner."
const OVERRIDE_REASON = "The empty authority store left this draft unassessed, so the partner records the review."
const REVIEW_ITEMS = [
  "Cause title and court correct",
  "Vakalatnama",
  "Affidavit / verification",
  "Annexures indexed and paginated (odd pagination, legal size)",
  "Limitation / laches addressed",
  "Statutory text pleaded as at relevant date (L17.1)",
  "Citations passed Gate 33",
  "Maintainability and alternate remedy addressed in grounds",
  "Urgent application, s.151 CPC exemption, stay application and undertaking (house style)",
  "Court fee: MANUAL — do not compute",
]
const FILING_TICKS = [
  "pleading",
  "annexures",
  "verification",
  "vakalatnama",
  "index_docket",
  "court_fee",
  "specific:limitation_laches_addressed",
]

test.describe.configure({ mode: "serial" })
test.setTimeout(180_000)

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set by scripts/e2e-lawyer-journey.sh`)
  return value
}

const email = () => requiredEnv("E2E_LAWYER_EMAIL")
const password = () => requiredEnv("E2E_LAWYER_PASSWORD")
const email2 = () => requiredEnv("E2E_LAWYER_2_EMAIL")
const password2 = () => requiredEnv("E2E_LAWYER_2_PASSWORD")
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

async function idToken(address = email(), secret = password()): Promise<string> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:19099"
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: address, password: secret, returnSecureToken: true }),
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

/**
 * The drafts screen remounts when the signed-in uid arrives. Text entered
 * before that sits on the signed-out form, which is thrown away. The fresh
 * required fields then block submit, so createDraft is never sent. listDrafts
 * is the request that screen sends once the uid is mounted.
 */
async function waitForDraftEditor(page: Page, navigate: () => Promise<unknown>): Promise<void> {
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/drafting/listDrafts") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await navigate()
  try {
    await listed
  } catch (err) {
    throw new Error(
      "listDrafts did not return HTTP 200 within 20s, so the signed-in draft form is not ready",
      { cause: err }
    )
  }
  const title = page.getByLabel("Draft title")
  await expect(title).toBeEnabled()
  await expect(title).toHaveValue("")
  await expect(page.getByRole("button", { name: "Save draft" })).toBeEnabled()
}

async function signIn(page: Page, address = email(), secret = password()): Promise<void> {
  await page.goto("/")
  await page.getByPlaceholder("email").fill(address)
  await page.getByPlaceholder("password").fill(secret)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByPlaceholder("email")).toBeVisible()
}

async function seedClient(token: string): Promise<{ clientId: string; name: string }> {
  const name = tokenName("Kestrel")
  const created = await postFunctions(token, "/api/d1/client/registerClient", {
    name,
    type: "individual",
    primaryMobile: uniquePhone(),
    classification: "internal",
  })
  return { clientId: String(created.clientId), name }
}

async function seedCheck(token: string, clientId: string): Promise<string> {
  const check = await postFunctions(token, "/api/d1/conflict/runConflictCheck", {
    client: { clientId },
    opposingParties: [{ name: tokenName("Vulture") }],
  })
  if (check.result !== "CLEAR") throw new Error(`seeded conflict check was ${String(check.result)}`)
  return String(check.checkId)
}

async function seedMatter(token: string, checkId: string): Promise<string> {
  const matter = await postFunctions(token, "/api/d1/matter/openMatter", {
    conflictCheckId: checkId,
    title: `Synthetic matter ${tokenName("M")}`,
    courtId: "SHC",
    classification: "internal",
    memberUserIds: [uid2()],
  })
  return String(matter.matterId)
}

async function seedDraft(token: string, matterId: string): Promise<string> {
  const draft = await postFunctions(token, "/api/d4/drafting/createDraft", {
    matterId,
    documentTypeId: TYPE_ID,
    title: DRAFT_TITLE,
    body: DRAFT_BODY,
    classification: "internal",
  })
  return String(draft.draftId)
}

async function seedGatedDraft(token: string, matterId: string): Promise<{ draftId: string; resultId: string; status: string }> {
  const draftId = await seedDraft(token, matterId)
  const gated = await postFunctions(token, "/api/d4/intelligence/gateDraft", {
    draftId,
    version: 1,
  })
  return { draftId, resultId: String(gated.resultId), status: String(gated.status) }
}

async function seedApprovedDraft(authorToken: string, approverToken: string, matterId: string): Promise<string> {
  const gated = await seedGatedDraft(authorToken, matterId)
  let acknowledgedOverrideId: string | undefined
  if (gated.status !== "OK") {
    const overridden = await postFunctions(approverToken, "/api/d4/drafting/overrideGate", {
      draftId: gated.draftId,
      version: 1,
      resultId: gated.resultId,
      reason: OVERRIDE_REASON,
    })
    const recorded = overridden.override as { overrideId?: string } | undefined
    acknowledgedOverrideId = recorded?.overrideId
  }
  await postFunctions(approverToken, "/api/d4/drafting/approveDraft", {
    draftId: gated.draftId,
    version: 1,
    resultId: gated.resultId,
    ...(acknowledgedOverrideId ? { acknowledgedOverrideId } : {}),
    reviewChecklist: REVIEW_ITEMS.map((item) => ({ item, evidence: REVIEW_EVIDENCE })),
    filingProduced: {
      manualTicks: FILING_TICKS.map((itemId) => ({ itemId, by: "partner", at: "2026-12-06T00:00:00.000Z" })),
    },
  })
  return gated.draftId
}

async function seedOpenedMatter(token: string): Promise<string> {
  const client = await seedClient(token)
  const checkId = await seedCheck(token, client.clientId)
  return seedMatter(token, checkId)
}

test("lawyer journey: client intake registers a client", async ({ page }) => {
  await signIn(page)
  await page.goto("/practice/intake")
  const name = tokenName("Kestrel")
  await page.getByLabel("Client name").fill(name)
  await page.getByLabel("Primary mobile").fill(uniquePhone())
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d1/client/registerClient") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Register client" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const json = (await response.json()) as { clientId?: string; clientCode?: string }
  expect(json.clientId).toBeTruthy()
  expect(json.clientCode).toBeTruthy()
  const outcome = page.getByTestId("outcome-registerClient")
  await expect(outcome).toHaveAttribute("data-outcome", "recorded")
  await expect(outcome).toHaveAttribute("data-http-status", "200")
  await expect(page.getByTestId("client-id")).toHaveText(json.clientId!)
  await expect(page.getByRole("link", { name: "Check this client for conflicts" })).toHaveAttribute(
    "href",
    new RegExp(json.clientId!)
  )
})

test("lawyer journey: conflict check shows the function result", async ({ page }) => {
  const token = await idToken()
  const client = await seedClient(token)
  await signIn(page)
  await page.goto(`/practice/conflicts?clientId=${client.clientId}`)
  await expect(page.getByLabel("Client id")).toHaveValue(client.clientId)
  await page.getByLabel("Opposing party name").fill(tokenName("Vulture"))
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d1/conflict/runConflictCheck") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Run conflict check" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const json = (await response.json()) as { checkId?: string; result?: string; hitCount?: number }
  expect(json.result).toBe("CLEAR")
  expect(json.checkId).toBeTruthy()
  expect(typeof json.hitCount).toBe("number")
  await expect(page.getByTestId("conflict-result")).toHaveText("CLEAR")
  await expect(page.getByTestId("conflict-check-id")).toHaveText(json.checkId!)
  await expect(page.getByTestId("outcome-runConflictCheck")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByRole("link", { name: "Open a matter from this check" })).toBeVisible()
})

test("lawyer journey: open matter calls openMatter", async ({ page }) => {
  const token = await idToken()
  const client = await seedClient(token)
  const checkId = await seedCheck(token, client.clientId)
  await signIn(page)
  await page.goto(`/practice/matters/open?conflictCheckId=${checkId}&clientId=${client.clientId}`)
  await expect(page.getByLabel("Conflict check id")).toHaveValue(checkId)
  const title = `Synthetic recovery ${tokenName("M")}`
  await page.getByLabel("Matter title").fill(title)
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d1/matter/openMatter") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Open matter" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const json = (await response.json()) as { matterId?: string; title?: string; conflictCheckId?: string }
  expect(json.matterId).toBeTruthy()
  expect(json.conflictCheckId).toBe(checkId)
  await expect(page.getByTestId("matter-id")).toHaveText(json.matterId!)
  await expect(page.getByTestId("outcome-openMatter")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByTestId("outcome-openMatter")).toHaveAttribute("data-http-status", "200")
  await expect(page.getByRole("link", { name: "Open the matter" })).toHaveAttribute("href", `/practice/matters/${json.matterId}`)
})

test("lawyer journey: document upload ingests the chosen file", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/documents`)
  const payload = `Synthetic exhibit ${randomUUID()}`
  await page.getByLabel("Document file").setInputFiles({
    name: "exhibit.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(payload),
  })
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d1/documents") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Upload document" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const json = (await response.json()) as { result?: { doc?: { id?: string } } }
  const documentId = json.result?.doc?.id
  expect(documentId).toBeTruthy()
  await expect(page.getByTestId("document-id")).toHaveText(documentId!)
  await expect(page.getByTestId("outcome-ingest")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByTestId("outcome-ingest")).toHaveAttribute("data-http-status", "200")
})

test("lawyer journey: contract maker assembles and exports a contract", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contracts/listContracts") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/contracts`)
  await listed
  await expect(page.getByRole("heading", { name: "Contract Maker" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
  await page.getByLabel("Title").fill("Mutual NDA")
  await page.getByLabel("First party").fill("Alpha (Pvt) Ltd")
  await page.getByLabel("Second party").fill("Beta Traders")
  await page.getByLabel("Effective date").fill("1 January 2026")
  await page.getByLabel("Governing city").fill("Karachi")
  const created = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contracts/createContract") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Assemble contract" }).click()
  const createRes = await created
  expect(createRes.status()).toBe(200)
  const json = (await createRes.json()) as { contractId?: string; assembledBody?: string }
  expect(json.contractId).toBeTruthy()
  expect(json.assembledBody).toContain("[SYNTHETIC SAMPLE")
  expect(json.assembledBody).toContain("[REQUIRES VERIFICATION]")
  await expect(page.getByTestId("contract-id")).toHaveText(json.contractId!)
  await expect(page.getByTestId("outcome-createContract")).toHaveAttribute("data-outcome", "recorded")
  const exported = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contracts/exportContract") && res.request().method() === "GET"
  )
  await page.getByRole("button", { name: "Export DOCX" }).click()
  const exportRes = await exported
  expect(exportRes.status()).toBe(200)
  const exportedJson = (await exportRes.json()) as { bytesBase64?: string; filename?: string; mediaType?: string }
  expect(exportedJson.filename).toMatch(/\.docx$/)
  expect(exportedJson.bytesBase64).toBeTruthy()
  expect(Buffer.from(exportedJson.bytesBase64!, "base64").subarray(0, 2).toString()).toBe("PK")
})

test("lawyer journey: contract review flags risk and exports a memorandum", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/listContractReviews") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/contract-reviews`)
  await listed
  await expect(page.getByRole("heading", { name: "Contract Review" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Corporate agreements" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Review" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
  await page.getByLabel("Title").fill("Other side NDA")
  await page.getByLabel("Instrument text").fill(
    "1. Indemnity\nThe Consultant shall indemnify the Company against all losses without limit.\n2. Term\nThis Agreement shall automatically renew for successive one-year terms.\n3. Governing law\nThis Agreement is governed by the laws of England and Wales. The courts of Karachi shall have exclusive jurisdiction."
  )
  const created = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/reviewContract") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Review contract" }).click()
  const createRes = await created
  expect(createRes.status()).toBe(200)
  const json = (await createRes.json()) as { reviewId?: string; memorandumBody?: string; flags?: Array<{ kind?: string }> }
  expect(json.reviewId).toBeTruthy()
  expect(json.memorandumBody).toContain("CONTRACT REVIEW MEMORANDUM")
  expect(json.memorandumBody).toContain("[REQUIRES VERIFICATION]")
  expect((json.flags ?? []).some((flag) => flag.kind === "one_sided_indemnity")).toBe(true)
  await expect(page.getByTestId("review-id")).toHaveText(json.reviewId!)
  await expect(page.getByTestId("outcome-reviewContract")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByRole("button", { name: "Open review" })).toBeVisible()
  const reopened = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/getContractReview") && res.request().method() === "GET"
  )
  await page.getByRole("button", { name: "Open review" }).click()
  const reopenRes = await reopened
  expect(reopenRes.status()).toBe(200)
  const reopenedJson = (await reopenRes.json()) as { reviewId?: string; memorandumBody?: string }
  expect(reopenedJson.reviewId).toBe(json.reviewId)
  expect(reopenedJson.memorandumBody).toContain("CONTRACT REVIEW MEMORANDUM")
  const exported = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/exportRiskReport") && res.request().method() === "GET"
  )
  await page.getByRole("button", { name: "Export memorandum DOCX" }).click()
  const exportRes = await exported
  expect(exportRes.status()).toBe(200)
  const exportedJson = (await exportRes.json()) as { bytesBase64?: string; filename?: string }
  expect(exportedJson.filename).toMatch(/\.docx$/)
  expect(exportedJson.bytesBase64).toBeTruthy()
  expect(Buffer.from(exportedJson.bytesBase64!, "base64").subarray(0, 2).toString()).toBe("PK")
})

test("lawyer journey: corporate agreements assemble a brief with gaps and export", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/agreements/listBriefs") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/agreements`)
  await listed
  await expect(page.getByRole("heading", { name: "Corporate agreements" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Maker" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Corporate agreements" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Contract Review" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Vault" })).toBeVisible()
  await page.getByLabel("Agreement type").selectOption("spa")
  await page.getByLabel("First party").fill("Alpha (Pvt) Ltd")
  await page.getByLabel("Governing city").fill("Karachi")
  const assembled = page.waitForResponse(
    (res) => res.url().includes("/api/d4/agreements/assembleFromBrief") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Assemble from brief" }).click()
  const assembleRes = await assembled
  expect(assembleRes.status()).toBe(200)
  const json = (await assembleRes.json()) as {
    contractId?: string
    briefId?: string
    assembledBody?: string
    gaps?: Array<{ field?: string }>
  }
  expect(json.contractId).toBeTruthy()
  expect(json.briefId).toBeTruthy()
  expect(json.assembledBody).toContain("[SYNTHETIC SAMPLE")
  expect(json.assembledBody).toContain("[REQUIRES VERIFICATION]")
  expect(json.assembledBody).toContain("[[GAP:")
  expect((json.gaps ?? []).length).toBeGreaterThan(0)
  await expect(page.getByTestId("agreement-contract-id")).toHaveText(json.contractId!)
  await expect(page.getByTestId("agreement-brief-id")).toHaveText(json.briefId!)
  await expect(page.getByTestId("agreement-gaps")).toBeVisible()
  await expect(page.getByTestId("outcome-assembleFromBrief")).toHaveAttribute("data-outcome", "recorded")
  const exported = page.waitForResponse(
    (res) => res.url().includes("/api/d4/agreements/exportAgreement") && res.request().method() === "GET"
  )
  await page.getByRole("button", { name: "Export DOCX" }).click()
  const exportRes = await exported
  expect(exportRes.status()).toBe(200)
  const exportedJson = (await exportRes.json()) as { bytesBase64?: string; filename?: string }
  expect(exportedJson.filename).toMatch(/\.docx$/)
  expect(exportedJson.bytesBase64).toBeTruthy()
  expect(Buffer.from(exportedJson.bytesBase64!, "base64").subarray(0, 2).toString()).toBe("PK")
})

function zipStore(files: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8")
    const compressed = deflateRawSync(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const localBytes = Buffer.concat([local, name, compressed])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(localBytes)
    centrals.push(Buffer.concat([central, name]))
    offset += localBytes.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

function syntheticDocx(body: string): Buffer {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body
    .split("\n")
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${line.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</w:t></w:r></w:p>`)
    .join("")}</w:body></w:document>`
  return zipStore([{ name: "word/document.xml", data: Buffer.from(xml, "utf8") }])
}

test("lawyer journey: contract review file picker uploads a DOCX", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/listContractReviews") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/contract-reviews`)
  await listed
  await page.getByLabel("Title").fill("Uploaded instrument")
  await page.getByLabel("Source").selectOption("upload")
  await page.getByLabel("Contract file").setInputFiles({
    name: "other-side.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: syntheticDocx(
      "1. Indemnity\nThe Consultant shall indemnify the Company against all losses without limit.\n2. Term\nThis Agreement shall automatically renew for successive one-year terms."
    ),
  })
  const created = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/reviewContract") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Review contract" }).click()
  const createRes = await created
  expect(createRes.status()).toBe(200)
  const json = (await createRes.json()) as { reviewId?: string; flags?: Array<{ kind?: string }> }
  expect(json.reviewId).toBeTruthy()
  expect((json.flags ?? []).some((flag) => flag.kind === "one_sided_indemnity")).toBe(true)
  await expect(page.getByTestId("review-id")).toHaveText(json.reviewId!)
  await expect(page.getByTestId("outcome-reviewContract")).toHaveAttribute("data-outcome", "recorded")
})

test("lawyer journey: contract review compares two versions side by side", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  const listed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/listContractReviews") && res.request().method() === "GET" && res.status() === 200,
    { timeout: 20_000 }
  )
  await page.goto(`/practice/matters/${matterId}/contract-reviews`)
  await listed
  const firstListed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/listContractReviews") && res.request().method() === "GET" && res.status() === 200
  )
  await page.getByLabel("Title").fill("Left instrument")
  await page.getByLabel("Instrument text").fill(
    "1. Indemnity\nThe Consultant shall indemnify the Company against all losses without limit.\n2. Term\nThis Agreement shall automatically renew for successive one-year terms.\n3. Non-compete\nThe Consultant shall not compete worldwide and in perpetuity."
  )
  const firstCreated = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/reviewContract") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Review contract" }).click()
  const firstRes = await firstCreated
  expect(firstRes.status()).toBe(200)
  const first = (await firstRes.json()) as { reviewId?: string }
  expect(first.reviewId).toBeTruthy()
  await firstListed
  const secondListed = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/listContractReviews") && res.request().method() === "GET" && res.status() === 200
  )
  await page.getByLabel("Title").fill("Right instrument")
  await page.getByLabel("Instrument text").fill(
    "1. Indemnity\nEach Party shall indemnify the other against third-party claims.\n2. Term\nThis Agreement continues until 31 December 2027."
  )
  const secondCreated = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/reviewContract") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Review contract" }).click()
  const secondRes = await secondCreated
  expect(secondRes.status()).toBe(200)
  const second = (await secondRes.json()) as { reviewId?: string }
  expect(second.reviewId).toBeTruthy()
  await secondListed
  await page.getByLabel("Left review").selectOption(first.reviewId!)
  await page.getByLabel("Right review").selectOption(second.reviewId!)
  const compared = page.waitForResponse(
    (res) => res.url().includes("/api/d4/contract-reviews/compareVersions") && res.request().method() === "GET"
  )
  await page.getByRole("button", { name: "Compare versions" }).click()
  const compareRes = await compared
  expect(compareRes.status()).toBe(200)
  const diff = (await compareRes.json()) as {
    flagChanges?: Array<{ kind?: string; change?: string }>
    clauseMapChanges?: Array<{ clauseTypeId?: string | null; change?: string }>
    sourceDiff?: unknown[]
  }
  expect((diff.sourceDiff ?? []).length).toBeGreaterThan(0)
  expect((diff.flagChanges ?? []).some((row) => row.kind === "auto_renewal" && row.change === "removed")).toBe(true)
  expect((diff.clauseMapChanges ?? []).some((row) => row.clauseTypeId === "non_compete" && row.change === "removed")).toBe(true)
  await expect(page.getByTestId("review-compare")).toBeVisible()
  await expect(page.getByTestId("compare-left")).toBeVisible()
  await expect(page.getByTestId("compare-right")).toBeVisible()
  await expect(page.getByTestId("compare-flag-changes")).toContainText("auto_renewal")
  await expect(page.getByTestId("compare-clause-map-changes")).toContainText("non_compete")
  await expect(page.getByTestId("outcome-compareVersions")).toHaveAttribute("data-outcome", "recorded")
})

test("lawyer journey: draft editor creates a functions draft", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  await signIn(page)
  await waitForDraftEditor(page, () => page.goto(`/practice/matters/${matterId}/drafts`))
  const title = page.getByLabel("Draft title")
  await page.getByLabel("Document type").selectOption(TYPE_ID)
  await title.fill(DRAFT_TITLE)
  await page.getByLabel("Draft body").fill(DRAFT_BODY)
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d4/drafting/createDraft") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Save draft" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const sent = response.request().postDataJSON() as { title?: string; body?: string }
  expect(sent.title).toBe(DRAFT_TITLE)
  expect(sent.body).toBe(DRAFT_BODY)
  const json = (await response.json()) as { draftId?: string; documentTypeId?: string; currentVersion?: number }
  expect(json.draftId).toBeTruthy()
  expect(json.documentTypeId).toBe(TYPE_ID)
  expect(json.currentVersion).toBe(1)
  await expect(page.getByTestId("draft-id")).toHaveText(json.draftId!)
  await expect(page.getByTestId("outcome-createDraft")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByRole("link", { name: "Citation gate" })).toHaveAttribute(
    "href",
    `/practice/matters/${matterId}/drafts/${json.draftId}/gate`
  )
})

test("lawyer journey: citation gate shows gateDraft and preflight", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  const draftId = await seedDraft(token, matterId)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/drafts/${draftId}/gate`)
  await expect(page.getByTestId("draft-body")).toHaveText(DRAFT_BODY)
  const gatePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d4/intelligence/gateDraft") && res.request().method() === "POST"
  )
  const preflightPromise = page.waitForResponse(
    (res) => res.url().includes("/api/d4/drafts") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Run citation gate" }).click()
  const gateResponse = await gatePromise
  const preflightResponse = await preflightPromise
  expect(gateResponse.status()).toBe(200)
  const gated = (await gateResponse.json()) as { status?: string; resultId?: string; draftId?: string }
  expect(gated.draftId).toBe(draftId)
  expect(gated.resultId).toBeTruthy()
  expect(gated.status).toBeTruthy()
  await expect(page.getByTestId("gate-status")).toHaveText(gated.status!)
  await expect(page.getByTestId("gate-result-id")).toHaveText(gated.resultId!)
  const gateOutcome = page.getByTestId("outcome-gateDraft")
  await expect(gateOutcome).toHaveAttribute("data-http-status", "200")
  await expect(gateOutcome).toHaveAttribute("data-outcome", gated.status === "OK" ? "recorded" : "blocked")
  expect(preflightResponse.status()).toBe(200)
  const preflight = (await preflightResponse.json()) as {
    result?: { result?: { citationStatus?: string; ok?: boolean } }
  }
  expect(preflight.result?.result?.citationStatus).toBeTruthy()
  await expect(page.getByTestId("preflight-citation-status")).toHaveText(preflight.result!.result!.citationStatus!)
  await expect(page.getByTestId("outcome-preflight")).toHaveAttribute("data-http-status", "200")
  await expect(page.getByRole("link", { name: "Partner approval" })).toBeVisible()
})

test("lawyer journey: partner approval locks a gated draft", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  const gated = await seedGatedDraft(token, matterId)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/drafts/${gated.draftId}/approve`)
  await expect(page.getByTestId("gate-status")).toHaveText(gated.status)
  await expect(page.getByTestId("second-partner-required")).toHaveText("A second partner's approval is required.")
  await expect(page.getByRole("button", { name: "Approve draft" })).toBeDisabled()
  await signOut(page)
  await signIn(page, email2(), password2())
  await page.goto(`/practice/matters/${matterId}/drafts/${gated.draftId}/approve`)
  await expect(page.getByTestId("gate-status")).toHaveText(gated.status)
  await expect(page.getByTestId("second-partner-required")).toHaveCount(0)
  const evidences = page.getByLabel("Review evidence")
  await expect(evidences).toHaveCount(REVIEW_ITEMS.length)
  for (let i = 0; i < REVIEW_ITEMS.length; i += 1) {
    await evidences.nth(i).fill(REVIEW_EVIDENCE)
  }
  const ticks = page.getByRole("checkbox", { name: "Filing item produced" })
  await expect(ticks).toHaveCount(FILING_TICKS.length)
  for (let i = 0; i < FILING_TICKS.length; i += 1) await ticks.nth(i).check()
  if (gated.status !== "OK") {
    await page.getByLabel("Override reason").fill(OVERRIDE_REASON)
    await page.getByRole("checkbox", { name: "Acknowledge gate override" }).check()
  }
  const approvePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d4/drafting/approveDraft") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Approve draft" }).click()
  const approveResponse = await approvePromise
  expect(approveResponse.status()).toBe(200)
  const approved = (await approveResponse.json()) as { draft?: { status?: string; locked?: boolean; draftId?: string } }
  expect(approved.draft?.draftId).toBe(gated.draftId)
  expect(approved.draft?.status).toBe("approved")
  expect(approved.draft?.locked).toBe(true)
  await expect(page.getByTestId("approval-status")).toHaveText("approved")
  await expect(page.getByTestId("outcome-approveDraft")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByTestId("second-actor-dialog")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Create filing package" })).toHaveAttribute(
    "href",
    `/practice/matters/${matterId}/filing?draftId=${gated.draftId}`
  )
})

test("lawyer journey: filing package is created from the approved draft", async ({ page }) => {
  const token = await idToken()
  const approver = await idToken(email2(), password2())
  const matterId = await seedOpenedMatter(token)
  const draftId = await seedApprovedDraft(token, approver, matterId)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/filing?draftId=${draftId}`)
  await expect(page.getByLabel("Draft id")).toHaveValue(draftId)
  const responsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/d4/filings") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Create filing package" }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  const json = (await response.json()) as { result?: { filingPackage?: { id?: string; draftId?: string; status?: string } } }
  const packageId = json.result?.filingPackage?.id
  expect(packageId).toBeTruthy()
  expect(json.result?.filingPackage?.draftId).toBe(draftId)
  await expect(page.getByTestId("package-id")).toHaveText(packageId!)
  const outcome = page.getByTestId("outcome-create_package")
  await expect(outcome).toHaveAttribute("data-outcome", "recorded")
  await expect(outcome).toHaveAttribute("data-http-status", "200")
  await expect(outcome).not.toHaveAttribute("data-code", "draft_not_canonical")
  await expect(page.getByTestId("second-actor-dialog")).toHaveCount(0)
})

test("lawyer journey: matter export downloads the manifest and document bytes", async ({ page }) => {
  const token = await idToken()
  const matterId = await seedOpenedMatter(token)
  const payload = `Synthetic bytes ${randomUUID()}`
  const ingest = await fetch(`${process.env.PLAYWRIGHT_BASE_URL}/api/d1/documents`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Firm-Id": firmId(),
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({
      action: "ingest",
      actorId: requiredEnv("E2E_LAWYER_UID"),
      firmId: firmId(),
      matterId,
      contentBase64: Buffer.from(payload).toString("base64"),
      sourceChannel: "web",
      mimeType: "text/plain",
      classification: "internal",
    }),
  })
  expect(ingest.status).toBe(200)
  await signIn(page)
  await page.goto(`/practice/matters/${matterId}/export`)
  const exportPromise = page.waitForResponse(
    (res) => res.url().includes("/api/d3/vault/generateExport") && res.request().method() === "POST"
  )
  const downloadPromise = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export matter record" }).click()
  const exportResponse = await exportPromise
  expect(exportResponse.status()).toBe(200)
  const requestKey = exportResponse.request().headers()["idempotency-key"]
  expect(requestKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  await expect(page.getByTestId("export-idempotency-key")).toHaveText(requestKey!)
  const manifest = (await exportResponse.json()) as {
    schema?: string
    contentHash?: string
    kind?: string
    matter?: { matterId?: string }
    documents?: Array<{ documentId?: string }>
  }
  expect(manifest.schema).toBe("sikander.matter-export.v1")
  expect((manifest as { documentContentHashAlg?: string }).documentContentHashAlg).toBe("sha256-firmId-then-bytes")
  expect(manifest.kind).toBe("record")
  expect(manifest.matter?.matterId).toBe(matterId)
  expect(manifest.contentHash).toMatch(/^[0-9a-f]{64}$/)
  expect(manifest.documents?.length).toBeGreaterThan(0)
  await expect(page.getByTestId("export-schema")).toHaveText("sikander.matter-export.v1")
  await expect(page.getByTestId("export-document-hash-alg")).toHaveText("sha256-firmId-then-bytes")
  await expect(page.getByTestId("export-content-hash")).toHaveText(manifest.contentHash!)
  await expect(page.getByTestId("outcome-generateExport")).toHaveAttribute("data-outcome", "recorded")
  const download = await downloadPromise
  expect(download.suggestedFilename()).toContain(matterId)
  expect(download.suggestedFilename()).toMatch(/\.json$/)
  const documentId = manifest.documents?.[0]?.documentId
  expect(documentId).toBeTruthy()
  const bytesResponse = page.waitForResponse(
    (res) => res.url().includes("/api/d1/documents") && res.url().includes("includeContent=true")
  )
  const filePromise = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download document bytes" }).first().click()
  const bytes = await bytesResponse
  expect(bytes.status()).toBe(200)
  const bytesJson = (await bytes.json()) as { contentBase64?: string; byteSize?: number; doc?: { mimeType?: string } }
  expect(Buffer.from(bytesJson.contentBase64 ?? "", "base64").toString("utf8")).toBe(payload)
  expect(bytesJson.byteSize).toBe(Buffer.byteLength(payload))
  expect(bytesJson.doc?.mimeType).toBe("text/plain")
  const file = await filePromise
  expect(file.suggestedFilename()).toBe(`${documentId}.txt`)
  expect(file.suggestedFilename()).not.toContain(".bin")
  const byteOutcome = page.getByTestId("outcome-document-bytes").first()
  await expect(byteOutcome).toHaveAttribute("data-outcome", "recorded")
  await expect(byteOutcome).not.toContainText(bytesJson.contentBase64 ?? "contentBase64")
})

test("lawyer journey: chained intake through export", async ({ page }) => {
  await signIn(page)
  await page.goto("/practice")
  await page.getByRole("link", { name: "Client intake" }).click()
  const clientName = tokenName("Kestrel")
  await page.getByLabel("Client name").fill(clientName)
  await page.getByLabel("Primary mobile").fill(uniquePhone())
  await page.getByRole("button", { name: "Register client" }).click()
  await expect(page.getByTestId("outcome-registerClient")).toHaveAttribute("data-http-status", "200")
  await page.getByRole("link", { name: "Check this client for conflicts" }).click()
  await page.getByLabel("Opposing party name").fill(tokenName("Vulture"))
  const checkPromise = page.waitForResponse((res) => res.url().includes("/runConflictCheck"))
  await page.getByRole("button", { name: "Run conflict check" }).click()
  const checkResponse = await checkPromise
  expect(checkResponse.status()).toBe(200)
  expect(((await checkResponse.json()) as { result?: string }).result).toBe("CLEAR")
  await page.getByRole("link", { name: "Open a matter from this check" }).click()
  await page.getByLabel("Matter title").fill(`Chained matter ${tokenName("M")}`)
  const openPromise = page.waitForResponse((res) => res.url().includes("/openMatter"))
  await page.getByRole("button", { name: "Open matter" }).click()
  const openResponse = await openPromise
  expect(openResponse.status()).toBe(200)
  const matterId = ((await openResponse.json()) as { matterId?: string }).matterId
  expect(matterId).toBeTruthy()
  await page.getByRole("link", { name: "Open the matter" }).click()
  await expect(page.getByTestId("matter-title")).toBeVisible()
  await page.getByLabel("Member user id").fill(uid2())
  await page.getByLabel("Member role").selectOption("partner")
  const addMemberPromise = page.waitForResponse(
    (res) => res.url().includes("/addMatterMember") && res.request().method() === "POST",
  )
  await page.getByRole("button", { name: "Add member" }).click()
  expect((await addMemberPromise).status()).toBe(200)
  await expect(page.getByTestId(`member-role-${uid2()}`)).toHaveText("partner")
  await page.getByRole("link", { name: "Documents" }).click()
  const exhibit = `Chained exhibit ${randomUUID()}`
  await page.getByLabel("Document file").setInputFiles({
    name: "chained.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(exhibit),
  })
  const ingestPromise = page.waitForResponse(
    (res) => res.url().includes("/api/d1/documents") && res.request().method() === "POST"
  )
  await page.getByRole("button", { name: "Upload document" }).click()
  expect((await ingestPromise).status()).toBe(200)
  await waitForDraftEditor(page, () => page.getByRole("link", { name: "Drafts" }).click())
  await page.getByLabel("Document type").selectOption(TYPE_ID)
  await page.getByLabel("Draft title").fill(DRAFT_TITLE)
  await page.getByLabel("Draft body").fill(DRAFT_BODY)
  const draftPromise = page.waitForResponse((res) => res.url().includes("/createDraft"))
  await page.getByRole("button", { name: "Save draft" }).click()
  const draftResponse = await draftPromise
  expect(draftResponse.status()).toBe(200)
  const draftId = ((await draftResponse.json()) as { draftId?: string }).draftId
  expect(draftId).toBeTruthy()
  await page.getByRole("link", { name: "Citation gate" }).click()
  const gatePromise = page.waitForResponse((res) => res.url().includes("/gateDraft"))
  await page.getByRole("button", { name: "Run citation gate" }).click()
  const gateResponse = await gatePromise
  expect(gateResponse.status()).toBe(200)
  const gated = (await gateResponse.json()) as { status?: string }
  expect(gated.status).toBeTruthy()
  await page.getByRole("link", { name: "Partner approval" }).click()
  await expect(page.getByTestId("second-partner-required")).toHaveText("A second partner's approval is required.")
  await expect(page.getByRole("button", { name: "Approve draft" })).toBeDisabled()
  await signOut(page)
  await signIn(page, email2(), password2())
  await page.goto(`/practice/matters/${matterId}/drafts/${draftId}/approve`)
  const evidences = page.getByLabel("Review evidence")
  for (let i = 0; i < REVIEW_ITEMS.length; i += 1) await evidences.nth(i).fill(REVIEW_EVIDENCE)
  const ticks = page.getByRole("checkbox", { name: "Filing item produced" })
  for (let i = 0; i < FILING_TICKS.length; i += 1) await ticks.nth(i).check()
  if (gated.status !== "OK") {
    await page.getByLabel("Override reason").fill(OVERRIDE_REASON)
    await page.getByRole("checkbox", { name: "Acknowledge gate override" }).check()
  }
  const approvePromise = page.waitForResponse((res) => res.url().includes("/approveDraft"))
  await page.getByRole("button", { name: "Approve draft" }).click()
  expect((await approvePromise).status()).toBe(200)
  await page.getByRole("link", { name: "Create filing package" }).click()
  const filingPromise = page.waitForResponse((res) => res.url().includes("/api/d4/filings") && res.request().method() === "POST")
  await page.getByRole("button", { name: "Create filing package" }).click()
  const filingResponse = await filingPromise
  expect(filingResponse.status()).toBe(200)
  const packageId = ((await filingResponse.json()) as { result?: { filingPackage?: { id?: string } } }).result?.filingPackage?.id
  expect(packageId).toBeTruthy()
  await page.getByRole("link", { name: "Export matter" }).click()
  const exportPromise = page.waitForResponse((res) => res.url().includes("/generateExport"))
  await page.getByRole("button", { name: "Export matter record" }).click()
  const exportResponse = await exportPromise
  expect(exportResponse.status()).toBe(200)
  const manifest = (await exportResponse.json()) as { schema?: string; matter?: { matterId?: string }; documents?: unknown[] }
  expect(manifest.schema).toBe("sikander.matter-export.v1")
  expect((manifest as { documentContentHashAlg?: string }).documentContentHashAlg).toBe("sha256-firmId-then-bytes")
  expect(manifest.matter?.matterId).toBe(matterId)
  expect((manifest.documents ?? []).length).toBeGreaterThan(0)
  await expect(page.getByTestId("export-schema")).toHaveText("sikander.matter-export.v1")
})

const PLANTED_BASE64 = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo"

type Fault = {
  name: string
  status: number
  code: string
  contentType: string
  body: string
  abort?: boolean
  hidden?: string
}

const FAULTS: Fault[] = [
  {
    name: "200 non-JSON",
    status: 200,
    code: "unreadable_body",
    contentType: "text/html",
    body: "<html><body>proxy error</body></html>",
    hidden: "proxy error",
  },
  {
    name: "200 JSON missing id",
    status: 200,
    code: "missing_identifier",
    contentType: "application/json",
    body: JSON.stringify({ ok: true, contentBase64: PLANTED_BASE64 }),
    hidden: PLANTED_BASE64,
  },
  {
    name: "500",
    status: 500,
    code: "upstream_failed",
    contentType: "application/json",
    body: JSON.stringify({ error: { code: "upstream_failed" } }),
  },
  {
    name: "403",
    status: 403,
    code: "forbidden",
    contentType: "application/json",
    body: JSON.stringify({ error: { code: "forbidden" } }),
  },
  {
    name: "abort",
    status: 0,
    code: "request_failed",
    contentType: "text/plain",
    body: "",
    abort: true,
  },
  {
    name: "504",
    status: 504,
    code: "unreadable_body",
    contentType: "text/plain",
    body: "gateway timeout",
    hidden: "gateway timeout",
  },
]

async function stubPost(page: Page, urlPart: string, fault: Fault): Promise<void> {
  await page.route(`**${urlPart}**`, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue()
      return
    }
    if (fault.abort) {
      await route.abort()
      return
    }
    await route.fulfill({ status: fault.status, contentType: fault.contentType, body: fault.body })
  })
}

async function expectFailure(page: Page, testId: string, fault: Fault): Promise<void> {
  const outcome = page.getByTestId(testId)
  await expect(outcome).toHaveAttribute("data-outcome", "failure")
  await expect(outcome).toHaveAttribute("data-http-status", String(fault.status))
  await expect(outcome).toHaveAttribute("data-code", fault.code)
  await expect(outcome).toContainText("Failed")
  await expect(outcome).not.toContainText("Recorded")
  if (fault.hidden) await expect(outcome).not.toContainText(fault.hidden)
}

test("lawyer journey: intake shows a failure for 200 non-JSON", async ({ page }) => {
  await signIn(page)
  await page.goto("/practice/intake")
  await page.getByLabel("Client name").fill(tokenName("Kestrel"))
  await page.getByLabel("Primary mobile").fill(uniquePhone())
  await stubPost(page, "/registerClient", FAULTS[0]!)
  await page.getByRole("button", { name: "Register client" }).click()
  await expectFailure(page, "outcome-registerClient", FAULTS[0]!)
  await expect(page.getByTestId("client-id")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Check this client for conflicts" })).toHaveCount(0)
})

test.describe("lawyer journey fault responses", () => {
  let matterId = ""
  let draftId = ""

  test.beforeAll(async () => {
    const token = await idToken()
    matterId = await seedOpenedMatter(token)
    draftId = (await seedGatedDraft(token, matterId)).draftId
  })

  async function prepareApproval(page: Page): Promise<void> {
    await signIn(page, email2(), password2())
    await page.goto(`/practice/matters/${matterId}/drafts/${draftId}/approve`)
    await expect(page.getByTestId("gate-status")).toBeVisible()
    const evidences = page.getByLabel("Review evidence")
    const count = await evidences.count()
    for (let i = 0; i < count; i += 1) await evidences.nth(i).fill(REVIEW_EVIDENCE)
    const ticks = page.getByRole("checkbox", { name: "Filing item produced" })
    const tickCount = await ticks.count()
    for (let i = 0; i < tickCount; i += 1) await ticks.nth(i).check()
    if (await page.getByLabel("Override reason").isVisible()) {
      await page.getByLabel("Override reason").fill(OVERRIDE_REASON)
    }
    const acknowledge = page.getByRole("checkbox", { name: "Acknowledge gate override" })
    if (await acknowledge.isVisible()) await acknowledge.check()
  }

  for (const fault of FAULTS) {
    test(`lawyer journey: approve shows a failure for ${fault.name}`, async ({ page }) => {
      await prepareApproval(page)
      await stubPost(page, "/approveDraft", fault)
      await page.getByRole("button", { name: "Approve draft" }).click()
      await expectFailure(page, "outcome-approveDraft", fault)
      await expect(page.getByRole("link", { name: "Create filing package" })).toHaveCount(0)
      await expect(page.getByTestId("approval-status")).toHaveCount(0)
    })

    test(`lawyer journey: filing shows a failure for ${fault.name}`, async ({ page }) => {
      await signIn(page)
      await page.goto(`/practice/matters/${matterId}/filing?draftId=${draftId}`)
      await expect(page.getByLabel("Draft id")).toHaveValue(draftId)
      await stubPost(page, "/api/d4/filings", fault)
      await page.getByRole("button", { name: "Create filing package" }).click()
      await expectFailure(page, "outcome-create_package", fault)
      await expect(page.getByTestId("package-id")).toHaveCount(0)
    })

    test(`lawyer journey: export shows a failure for ${fault.name}`, async ({ page }) => {
      await signIn(page)
      await page.goto(`/practice/matters/${matterId}/export`)
      await stubPost(page, "/generateExport", fault)
      await page.getByRole("button", { name: "Export matter record" }).click()
      await expectFailure(page, "outcome-generateExport", fault)
      await expect(page.getByTestId("export-schema")).toHaveCount(0)
      await expect(page.getByTestId("export-content-hash")).toHaveCount(0)
    })
  }
})
