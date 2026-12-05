import { expect, test, type Page } from "@playwright/test"

/**
 * E-R1-01. Every dual-control step asks again. The second actor's Firebase
 * session is memory-only and is discarded with the app after the exchange,
 * so no refresh token remains in IndexedDB or localStorage.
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

async function authStateMentions(page: Page, needle: string): Promise<string[]> {
  return page.evaluate(async (uid) => {
    const hits: string[] = []
    const databases = (await indexedDB.databases?.()) ?? []
    for (const info of databases) {
      if (!info.name) continue
      const text = await new Promise<string>((resolve) => {
        const request = indexedDB.open(info.name as string)
        request.onerror = () => resolve("")
        request.onsuccess = () => {
          const db = request.result
          const names = [...db.objectStoreNames]
          if (names.length === 0) {
            db.close()
            resolve("")
            return
          }
          const tx = db.transaction(names, "readonly")
          let pending = names.length
          let buf = ""
          for (const name of names) {
            const all = tx.objectStore(name).getAll()
            all.onerror = () => {
              pending -= 1
              if (pending === 0) {
                db.close()
                resolve(buf)
              }
            }
            all.onsuccess = () => {
              buf += JSON.stringify(all.result)
              pending -= 1
              if (pending === 0) {
                db.close()
                resolve(buf)
              }
            }
          }
        }
      })
      if (text.includes(uid)) hits.push(info.name)
    }
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? ""
      const value = localStorage.getItem(key) ?? ""
      if (key.includes(uid) || value.includes(uid)) hits.push(`local:${key}`)
    }
    return hits
  }, needle)
}

test("three dual-control steps each ask, then no second-actor auth state remains", async ({ page }) => {
  test.setTimeout(180_000)
  const uidC = requiredEnv("E2E_OPS_UID_C")
  await page.goto("/ops")
  await signIn(page, requiredEnv("E2E_CONSOLE_EMAIL"), requiredEnv("E2E_CONSOLE_PASSWORD"))
  await page.locator("label").filter({ hasText: /^matterId/ }).locator("input").fill("matter-synthetic")
  await page.locator("label").filter({ hasText: /^packageId/ }).locator("input").fill("package-synthetic")
  await page.getByRole("button", { name: /Batch E actions/ }).click()

  const steps = ["set backup owner", "record variance remediation", "extend breach waiver"]
  for (const step of steps) {
    const dialog = page.getByTestId("second-actor-dialog")
    await expect(dialog).toBeVisible({ timeout: 90_000 })
    await expect(page.getByTestId("second-actor-step")).toContainText(step)
    await expect(page.getByTestId("second-actor-target")).toContainText("package-synthetic")
    await page.getByTestId("second-actor-email").fill(requiredEnv("E2E_OPS_EMAIL_C"))
    await page.getByTestId("second-actor-password").fill(requiredEnv("E2E_OPS_PASSWORD_C"))
    await page.getByTestId("second-actor-submit").click()
    await expect(dialog).toBeHidden({ timeout: 20_000 })
    expect(await authStateMentions(page, uidC)).toEqual([])
  }
})
