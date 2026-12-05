/**
 * PR306-CI-001: the browser console calls the Functions `api` on another origin
 * with Authorization, so the browser sends a preflight. These tests pin the
 * allowlist. They fail while the router answers OPTIONS as an ordinary method
 * and never sets Access-Control-Allow-Origin.
 */
import { afterEach, describe, expect, it } from "vitest"
import type { Operation } from "../src/p5/common"
import { createRouter, type Route } from "../src/http/routerRuntime"
import { mockRes } from "./emu"

const ALLOWED = "https://legal-os-staging-omega.vercel.app"
const EVIL = "https://evil.example"
const LOOPBACK = "http://127.0.0.1:3000"
const LOOPBACK_V6 = "http://[::1]:3000"
const ENV_KEYS = ["SIKANDER_CONSOLE_ALLOWED_ORIGINS", "K_SERVICE", "FUNCTION_TARGET", "FUNCTIONS_EMULATOR"] as const

const op: Operation = {
  auth: "firm",
  kind: "general",
  action: "t.cors",
  target: "t",
  run: async () => ({ ok: true }),
}
const routes: Route[] = [{ method: "POST", path: "/api/t/cors/probe", handler: op, kind: "general" }]
const router = createRouter(routes)

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key]
})

function headerList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .sort()
}

async function call(input: { method?: string; path?: string; origin?: string; requestMethod?: string; requestHeaders?: string }) {
  const headers: Record<string, string> = {}
  if (input.origin !== undefined) headers.origin = input.origin
  if (input.requestMethod !== undefined) headers["access-control-request-method"] = input.requestMethod
  if (input.requestHeaders !== undefined) headers["access-control-request-headers"] = input.requestHeaders
  const { res, out } = mockRes()
  await router(
    {
      method: input.method ?? "GET",
      path: input.path ?? "/api/t/cors/missing",
      headers,
      body: {},
      rawBody: Buffer.from("{}"),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}

describe("Functions api CORS allowlist", () => {
  it("allows an exact configured origin and sets Vary: Origin", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = ALLOWED
    const out = await call({ origin: ALLOWED })
    expect(out.status).toBe(404)
    expect(out.headers["access-control-allow-origin"]).toBe(ALLOWED)
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).not.toContain("*")
    expect(out.headers["access-control-allow-credentials"]).toBeUndefined()
  })

  it("does not reflect a disallowed origin", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = ALLOWED
    const out = await call({ origin: EVIL })
    expect(out.status).toBe(404)
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
  })

  it("sets Vary: Origin and no allow-origin when the Origin header is missing", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = ALLOWED
    const out = await call({})
    expect(out.status).toBe(404)
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
  })

  it("answers an allowed preflight with 204 and only the console methods and headers", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = `${ALLOWED}, *`
    const out = await call({
      method: "OPTIONS",
      path: "/api/t/cors/probe",
      origin: ALLOWED,
      requestMethod: "POST",
      requestHeaders: "authorization, content-type, x-firm-id, idempotency-key",
    })
    expect(out.status).toBe(204)
    expect(out.body).toBeUndefined()
    expect(out.ended).toBe(true)
    expect(out.headers["access-control-allow-origin"]).toBe(ALLOWED)
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-credentials"]).toBeUndefined()
    expect(headerList(out.headers["access-control-allow-methods"])).toEqual(["get", "post", "put"])
    expect(headerList(out.headers["access-control-allow-headers"])).toEqual([
      "authorization",
      "content-type",
      "idempotency-key",
      "x-firm-id",
    ])
  })

  it("does not allow a preflight from an origin that is not on the list", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = ALLOWED
    const out = await call({
      method: "OPTIONS",
      path: "/api/t/cors/probe",
      origin: EVIL,
      requestMethod: "POST",
      requestHeaders: "authorization, content-type, x-firm-id, idempotency-key",
    })
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
    expect(out.status).not.toBe(204)
    expect(out.headers["access-control-allow-methods"]).toBeUndefined()
  })

  it("allows no cross-origin browser when the allowlist is unset on a deployed runtime", async () => {
    process.env.K_SERVICE = "api"
    const out = await call({ origin: ALLOWED })
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
  })

  it("defaults an emulator with no allowlist to loopback origins only", async () => {
    process.env.FUNCTIONS_EMULATOR = "true"
    const loopback = await call({ origin: LOOPBACK })
    expect(loopback.headers["access-control-allow-origin"]).toBe(LOOPBACK)
    const loopbackV6 = await call({
      method: "OPTIONS",
      path: "/api/t/cors/probe",
      origin: LOOPBACK_V6,
      requestMethod: "POST",
      requestHeaders: "authorization, content-type, x-firm-id, idempotency-key",
    })
    expect(loopbackV6.status).toBe(204)
    expect(loopbackV6.headers["access-control-allow-origin"]).toBe(LOOPBACK_V6)
    const publicOrigin = await call({ origin: ALLOWED })
    expect(publicOrigin.headers["vary"]).toBe("Origin")
    expect(publicOrigin.headers["access-control-allow-origin"]).toBeUndefined()
  })

  it("does not treat a wildcard entry as every origin", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = "*"
    const out = await call({ origin: EVIL })
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
  })

  it("refuses a preflight whose method is outside GET, POST and PUT", async () => {
    process.env.K_SERVICE = "api"
    process.env.SIKANDER_CONSOLE_ALLOWED_ORIGINS = ALLOWED
    const out = await call({
      method: "OPTIONS",
      path: "/api/t/cors/probe",
      origin: ALLOWED,
      requestMethod: "DELETE",
      requestHeaders: "authorization",
    })
    expect(out.headers["vary"]).toBe("Origin")
    expect(out.headers["access-control-allow-origin"]).toBeUndefined()
    expect(out.status).not.toBe(204)
  })
})
