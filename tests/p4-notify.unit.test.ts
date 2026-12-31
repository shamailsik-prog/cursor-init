import { describe, expect, it } from "vitest"
import { requireInAppOnly } from "../functions/src/p4/notify/channels"
import { notificationDocId } from "../functions/src/p4/notify/derive"
import { inQuietHours, pktMinutes } from "../functions/src/p4/notify/quietHours"
import { decide } from "../platform/p5/permissionDecision"
import { HttpError } from "../functions/src/http/errors"

function refused(data: Record<string, unknown>, code: string) {
  try {
    requireInAppOnly(data)
    throw new Error(`expected ${JSON.stringify(data)} to be refused`)
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).status).toBe(400)
    expect((err as HttpError).code).toBe(code)
  }
}

describe("P4 notification centre unit", () => {
  it("rejects WhatsApp, SMS and email with 400 channel_disabled", () => {
    for (const channel of ["whatsapp", "sms", "email", "WhatsApp"]) {
      refused({ channel }, "channel_disabled")
    }
    refused({ channels: { in_app: true, whatsapp: true } }, "channel_disabled")
    expect(requireInAppOnly({ channels: { in_app: true } })).toEqual({ in_app: true })
    expect(requireInAppOnly({ channel: "in_app" })).toEqual({ in_app: true })
  })

  it("M02: top-level whatsapp, sms and email give 400 channel_disabled", () => {
    refused({ whatsapp: true }, "channel_disabled")
    refused({ sms: true }, "channel_disabled")
    refused({ email: "alerts@example.test" }, "channel_disabled")
  })

  it("rejects push, webhook, delivery, empty channel and a non-string channel", () => {
    refused({ push: true }, "channel_disabled")
    refused({ webhook: "https://example.test/hook" }, "channel_disabled")
    refused({ delivery: "sms" }, "channel_disabled")
    refused({ channel: "" }, "channel_disabled")
    refused({ channel: ["sms"] }, "channel_disabled")
    refused({ channel: "in_app_and_sms" }, "channel_disabled")
    refused({ pager: true }, "invalid_body")
  })

  it("evaluates quiet hours in Asia/Karachi, including an overnight window", () => {
    // 2026-12-31 17:30 UTC = 22:30 PKT
    const late = Date.UTC(2026, 11, 31, 17, 30, 0)
    expect(pktMinutes(late)).toBe(22 * 60 + 30)
    expect(inQuietHours(late, { start: "22:00", end: "07:00" })).toBe(true)
    // 2026-12-31 04:00 UTC = 09:00 PKT
    const morning = Date.UTC(2026, 11, 31, 4, 0, 0)
    expect(pktMinutes(morning)).toBe(9 * 60)
    expect(inQuietHours(morning, { start: "22:00", end: "07:00" })).toBe(false)
    expect(inQuietHours(late, null)).toBe(false)
    expect(inQuietHours(late, { start: "22:00", end: "22:00" })).toBe(false)
  })

  it("builds a stable notification id from firm, user, kind and source", () => {
    const a = notificationDocId("firm-a", "user-1", "hearing", "app-1")
    const b = notificationDocId("firm-a", "user-1", "hearing", "app-1")
    const c = notificationDocId("firm-a", "user-2", "hearing", "app-1")
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it("allows staff notify actions and denies clients and accounts", () => {
    const staff = { role: "associate", firmId: "firm-a", clearanceLevel: "confidential" as const }
    expect(decide(staff, "notify.read", undefined, false)).toEqual({ allow: true, reason: "ok" })
    expect(decide({ ...staff, role: "intern" }, "notify.mark_read", undefined, false).allow).toBe(true)
    expect(decide({ ...staff, role: "client" }, "notify.read", undefined, false)).toEqual({
      allow: false,
      reason: "client-denied",
    })
    expect(decide({ ...staff, role: "accounts" }, "notify.prefs", undefined, false)).toEqual({
      allow: false,
      reason: "accounts-register-only",
    })
  })
})
