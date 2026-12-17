import { expect, test } from "@playwright/test"

test.use({
  geolocation: { latitude: 24.856, longitude: 67.011, accuracy: 10 },
  permissions: ["geolocation"],
})
test.setTimeout(180_000)

test("court presence: geofence, appearance, check-in and the daily report", async ({ page }) => {
  const email = process.env.E2E_CONSOLE_EMAIL
  const password = process.env.E2E_CONSOLE_PASSWORD
  const matterId = process.env.E2E_MATTER_ID
  if (!email || !password || !matterId) {
    throw new Error("E2E_CONSOLE_EMAIL, E2E_CONSOLE_PASSWORD and E2E_MATTER_ID must be set")
  }
  await page.addInitScript(() => {
    const position = {
      coords: {
        latitude: 24.856,
        longitude: 67.011,
        accuracy: 10,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
        toJSON() {
          return this
        },
      },
      timestamp: Date.now(),
      toJSON() {
        return this
      },
    }
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition(success: (pos: GeolocationPosition) => void) {
          success(position as GeolocationPosition)
        },
        watchPosition() {
          return 0
        },
        clearWatch() {},
      },
    })
  })
  const leaked: string[] = []
  page.on("request", (req) => {
    const url = req.url().toLowerCase()
    if (url.includes("twilio") || url.includes("whatsapp") || url.includes("/sms")) leaked.push(url)
  })

  await page.goto("/")
  await page.getByPlaceholder("email").fill(email)
  await page.getByPlaceholder("password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText("Signed in")).toBeVisible()

  await page.goto("/practice")
  await page.getByRole("link", { name: "Court presence" }).click()
  await expect(page.getByRole("heading", { name: "Court presence" })).toBeVisible()
  await expect(page.getByText("does not send SMS")).toBeVisible()
  await expect(page.getByText("does not transmit anything to a court")).toBeVisible()

  await page.getByTestId("matter-id").fill(matterId)
  await page.getByTestId("save-geofence").click()
  await expect(page.getByTestId("outcome-upsertCourtGeofence")).toHaveAttribute("data-outcome", "recorded")

  await page.getByTestId("assign-appearance").click()
  await expect(page.getByTestId("outcome-assignAppearance")).toHaveAttribute("data-outcome", "recorded")
  await expect(page.getByTestId("appearance-id")).not.toHaveValue("")

  await page.getByTestId("outcome-text").fill("Adjourned on the synthetic list")
  await page.getByTestId("record-outcome").click()
  await expect(page.getByTestId("outcome-recordHearingOutcome")).toHaveAttribute("data-outcome", "recorded")

  await page.getByTestId("location-consent").check()
  await page.getByTestId("check-in").click()
  await expect(page.getByTestId("outcome-checkIn")).toHaveAttribute("data-outcome", "recorded", { timeout: 20_000 })
  await page.getByTestId("check-out").click()
  await expect(page.getByTestId("outcome-checkOut")).toHaveAttribute("data-outcome", "recorded", { timeout: 20_000 })
  await expect(page.getByTestId("last-duration")).toHaveText(/\d+ minutes/)

  const pkt = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10)
  await page.getByTestId("report-date").fill(pkt)
  await page.getByTestId("load-report").click()
  const report = page.getByTestId("attendance-report")
  await expect(report).toBeVisible()
  await expect(report).toContainText("city-courts")
  await expect(report).not.toContainText('"lat"')
  await expect(report).not.toContainText('"lng"')

  await page.getByTestId("court-key").fill("manual-yard")
  await page.getByTestId("manual-check-in").click()
  await expect(page.getByTestId("outcome-checkIn")).toHaveAttribute("data-outcome", "recorded", { timeout: 20_000 })
  await page.getByTestId("manual-check-out").click()
  await expect(page.getByTestId("outcome-checkOut")).toHaveAttribute("data-outcome", "recorded", { timeout: 20_000 })
  await page.getByTestId("load-report").click()
  await expect(page.getByTestId("visit-row").filter({ hasText: "manual" })).toBeVisible()
  expect(leaked).toEqual([])
})
