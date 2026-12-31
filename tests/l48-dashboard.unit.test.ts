import { describe, expect, it } from "vitest"
import { HttpError } from "../functions/src/http/errors"
import { membershipIsActive } from "../functions/src/d5/internalDiscovery/membership"
import { refuseAccess } from "../functions/src/p4/dashboard/errors"
import { isDashboardRole, DASHBOARD_ROLES, DASHBOARD_TIMEZONE } from "../functions/src/p4/dashboard/types"
import { quickActions } from "../functions/src/p4/dashboard/assemble"
import { pktDayKey, pktDayStartMs } from "../lib/court-presence/time"

describe("L4.8 command dashboard unit", () => {
  it("allows partner, associate and clerk and denies intern, accounts and client", () => {
    expect([...DASHBOARD_ROLES]).toEqual(["partner", "associate", "clerk"])
    expect(isDashboardRole("partner")).toBe(true)
    expect(isDashboardRole("associate")).toBe(true)
    expect(isDashboardRole("clerk")).toBe(true)
    expect(isDashboardRole("intern")).toBe(false)
    expect(isDashboardRole("accounts")).toBe(false)
    expect(isDashboardRole("client")).toBe(false)
  })

  it("membershipIsActive: missing active is active; only explicit true stays active", () => {
    expect(membershipIsActive(undefined)).toBe(false)
    expect(membershipIsActive({})).toBe(true)
    expect(membershipIsActive({ active: true })).toBe(true)
    expect(membershipIsActive({ active: false })).toBe(false)
    expect(membershipIsActive({ active: null })).toBe(false)
    expect(membershipIsActive({ active: "yes" })).toBe(false)
    expect(membershipIsActive({ active: "true" })).toBe(false)
  })

  it("maps access 403 to 404 not_found and keeps 503", () => {
    try {
      refuseAccess(new HttpError(403, "partner_only"))
      throw new Error("expected throw")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(404)
      expect((err as HttpError).code).toBe("not_found")
    }
    try {
      refuseAccess(new HttpError(503, "audit_unavailable"))
      throw new Error("expected throw")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(503)
      expect((err as HttpError).code).toBe("audit_unavailable")
    }
  })

  it("uses Asia/Karachi civil days for today and tomorrow", () => {
    expect(DASHBOARD_TIMEZONE).toBe("Asia/Karachi")
    const noonPkt = Date.UTC(2026, 11, 31, 7, 0, 0)
    const today = pktDayKey(noonPkt)
    expect(today).toBe("2026-12-31")
    const tomorrow = pktDayKey(pktDayStartMs(today) + 24 * 60 * 60 * 1000)
    expect(tomorrow).toBe("2027-01-01")
  })

  it("clerk quick actions stay in-app and omit send channels", () => {
    const clerk = quickActions("clerk")
    const joined = clerk.map((a) => `${a.id} ${a.href} ${a.label}`).join(" ")
    expect(joined.toLowerCase()).not.toMatch(/whatsapp|sms|email/)
    expect(clerk.some((a) => a.href === "/practice/court-presence")).toBe(true)
    const partner = quickActions("partner")
    expect(partner.some((a) => a.href === "/practice/conflicts")).toBe(true)
  })
})
