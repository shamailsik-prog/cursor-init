import { afterEach, describe, expect, it, vi } from "vitest"
import { bearerNeedsRefresh } from "@/lib/console/bearer-freshness"
import {
  guardedConsoleCall,
  publishLiveSession,
  registerLiveBearerRefresher,
} from "@/lib/console/live-session"

function jwt(expSeconds: number | null): string {
  const payload = expSeconds === null ? { user_id: "uid-a" } : { exp: expSeconds, user_id: "uid-a" }
  return `hdr.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`
}

describe("bearer freshness", () => {
  afterEach(() => {
    registerLiveBearerRefresher(null)
    vi.unstubAllGlobals()
  })

  it("asks for a new bearer when expiry is inside five minutes", () => {
    const now = 1_700_000_000_000
    const soon = jwt(Math.floor(now / 1000) + 60)
    const later = jwt(Math.floor(now / 1000) + 30 * 60)
    expect(bearerNeedsRefresh(soon, now)).toBe(true)
    expect(bearerNeedsRefresh(later, now)).toBe(false)
    expect(bearerNeedsRefresh(jwt(null), now)).toBe(true)
    expect(bearerNeedsRefresh("token", now)).toBe(false)
  })

  it("sends the refreshed bearer on an ops call", async () => {
    const now = Date.now()
    const stale = jwt(Math.floor(now / 1000) + 30)
    const fresh = jwt(Math.floor(now / 1000) + 60 * 60)
    publishLiveSession({
      generation: 3,
      uid: "uid-a",
      idToken: stale,
      firmId: "firm-a",
      consistent: true,
    })
    registerLiveBearerRefresher(async () => fresh)
    let authorization = ""
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        authorization = new Headers(init?.headers).get("authorization") ?? ""
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      })
    )
    await guardedConsoleCall(
      { generation: 3, uid: "uid-a", runId: 1 },
      { step: "Read tenancy audit", method: "GET", path: "/api/p5/tenancy" },
      () => {}
    )
    expect(authorization).toBe(`Bearer ${fresh}`)
  })
})
