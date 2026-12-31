import { expect, test } from "@playwright/test"

/**
 * P4 Notification Centre screen. In-app only. Synthetic emulator data.
 */
test("notification centre is on the practice nav and keeps existing links", async ({ page }) => {
  await page.goto("/practice/notifications")
  await expect(page.getByTestId("notifications-heading")).toHaveText("Notification centre")
  const nav = page.getByTestId("practice-nav")
  await expect(nav.getByRole("link", { name: "Law library" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Citation viewer" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Statutes" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Court presence" })).toBeVisible()
  await expect(nav.getByRole("link", { name: "Notifications" })).toBeVisible()
  await expect(page.getByTestId("notifications-priority")).toBeVisible()
  await expect(page.getByTestId("notifications-save-prefs")).toBeVisible()
})
