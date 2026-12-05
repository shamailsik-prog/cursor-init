/**
 * PR306-E2E-004: the console must send a matter the user chose to Committee Brain,
 * and must not call Functions when none is chosen.
 *
 * The Functions check stays: a call that does reach the emulator with a matter
 * the caller cannot read is still refused (membership, clearance). No provider
 * call: the synthetic firm has no AI budget, and provider key variables are
 * cleared in this process.
 */
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { createElement } from "react"
import { executeConsoleApiCall } from "@/lib/console/execute-console-api-call"
import { functionsApiBaseUrl } from "@/lib/console/functions-emulator-url"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import {
  HAS_AUTH_FIRESTORE_EMULATORS,
  HAS_FUNCTIONS_HTTP_EMULATOR,
} from "@/tests/helpers/emulator-require"
import { adminDb, mintIdToken, uniq } from "@/tests/helpers/emulator-auth"

const MATTER_MESSAGE = "Choose a matter before calling Committee Brain."
const AUTH = { idToken: "synthetic-console-token", firmId: "firm-synthetic" }
const COMMITTEE_TEXT = "Summarise operator-risk posture for this matter."

const savedEnv = {
  SIKANDER_AUTH_MODE: process.env.SIKANDER_AUTH_MODE,
  keys: Object.fromEntries(PROVIDER_KEY_ENV_NAMES.map((name) => [name, process.env[name]])),
}

function clearProviderKeysAndInsecureDev(): void {
  delete process.env.SIKANDER_AUTH_MODE
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

function restoreEnv(): void {
  if (savedEnv.SIKANDER_AUTH_MODE === undefined) delete process.env.SIKANDER_AUTH_MODE
  else process.env.SIKANDER_AUTH_MODE = savedEnv.SIKANDER_AUTH_MODE
  for (const name of PROVIDER_KEY_ENV_NAMES) {
    const value = savedEnv.keys[name]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined
  const error = (body as { error?: { code?: string; message?: string } }).error
  return error?.code
}

function errorMessage(body: unknown): string {
  if (!body || typeof body !== "object") return ""
  const error = (body as { error?: { message?: string } }).error
  return typeof error?.message === "string" ? error.message : ""
}

function sliceBetween(source: string, startMark: string, endMark: string): string {
  const start = source.indexOf(startMark)
  const end = source.indexOf(endMark, start + startMark.length)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe("PR306-E2E-004 console Committee Brain matter", () => {
  beforeEach(() => {
    clearProviderKeysAndInsecureDev()
    vi.stubEnv("NODE_ENV", "test")
    vi.stubEnv("SIKANDER_FUNCTIONS_API_BASE_URL", "http://127.0.0.1:9")
    vi.stubEnv("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL", "")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    restoreEnv()
  })

  it("blocks a Committee Brain call with no matter before any Functions fetch", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }))
    const result = await executeConsoleApiCall(
      AUTH,
      {
        method: "POST",
        path: "/api/p1/committee-brain",
        body: {
          actorId: "partner_a",
          body: COMMITTEE_TEXT,
          classification: "internal",
          purpose: "ops-audit",
          partyNames: ["Client A"],
        },
      },
      { functionsFetchImpl: fetchImpl }
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(errorCode(result.body)).toBe("matter_required")
    expect(errorMessage(result.body)).toBe(MATTER_MESSAGE)
  })

  it("blocks a blank or whitespace matter the same way", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }))
    const result = await executeConsoleApiCall(
      AUTH,
      {
        method: "POST",
        path: "/api/p1/committee-brain",
        body: {
          matterId: "   ",
          body: COMMITTEE_TEXT,
          classification: "internal",
          purpose: "ops-audit",
          partyNames: ["Client A"],
        },
      },
      { functionsFetchImpl: fetchImpl }
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(errorCode(result.body)).toBe("matter_required")
    expect(errorMessage(result.body)).toBe(MATTER_MESSAGE)
  })

  it("forwards the matter the console body names", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ blocked: true, reason: "budget_not_set" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
    const result = await executeConsoleApiCall(
      AUTH,
      {
        method: "POST",
        path: "/api/p1/committee-brain",
        body: {
          actorId: "partner_a",
          matterId: " matter-chosen ",
          body: COMMITTEE_TEXT,
          classification: "internal",
          purpose: "ops-audit",
          partyNames: ["Client A"],
        },
      },
      { functionsFetchImpl: fetchImpl }
    )
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const init = fetchImpl.mock.calls[0]?.[1]
    const sent = JSON.parse(String(init?.body)) as { matterId?: string; firmId?: string; body?: string }
    expect(sent.matterId).toBe("matter-chosen")
    expect(sent.body).toBe(COMMITTEE_TEXT)
    expect(sent.firmId).toBe(AUTH.firmId)
    expect(result.status).not.toBe(400)
    expect(errorCode(result.body)).not.toBe("matter_required")
  })

  it("ops step 9 uses the fixture matter and throws before the API call when it is empty", () => {
    const source = readFileSync("app/ops/operator-audit-console.tsx", "utf8")
    const fn = sliceBetween(source, "async function postCommitteeBrainOutput", "async function readCommitteeBrainOutputs")
    const gate = fn.indexOf("committeeBrainConsoleBody")
    const refusal = fn.indexOf("if (!prepared.ok) throw new Error(prepared.message)")
    const call = fn.indexOf("runApiCall")
    expect(gate).toBeGreaterThan(-1)
    expect(fn).toContain("matterId")
    expect(refusal).toBeGreaterThan(gate)
    expect(call).toBeGreaterThan(refusal)
  })

  it("the Committee Brain tab gates on a chosen matter before committeeBrainViaFunctions", () => {
    const source = readFileSync("app/foundation-console.tsx", "utf8")
    expect(source).toContain("CommitteeBrainMatterField")
    const fn = sliceBetween(source, "async function runCommitteeBrain", "return (")
    const gate = fn.indexOf("committeeBrainMatterGate")
    const call = fn.indexOf("committeeBrainViaFunctions")
    expect(gate).toBeGreaterThan(-1)
    expect(call).toBeGreaterThan(gate)
  })

  it("the matter field shows the block and does not treat an empty value as chosen", async () => {
    let mod: typeof import("@/app/committee-brain-matter-field")
    try {
      mod = await import("@/app/committee-brain-matter-field")
    } catch {
      expect.fail("Committee Brain tab has no matter field component")
    }
    expect(mod.committeeBrainMatterGate("")).toEqual({ ok: false, message: MATTER_MESSAGE })
    expect(mod.committeeBrainMatterGate("   ")).toEqual({ ok: false, message: MATTER_MESSAGE })
    expect(mod.committeeBrainMatterGate(" matter-chosen ")).toEqual({ ok: true, matterId: "matter-chosen" })
    const blocked = mod.committeeBrainConsoleBody({
      matterId: "",
      actorId: "partner_a",
      body: COMMITTEE_TEXT,
      classification: "internal",
      purpose: "ops-audit",
      partyNames: ["Client A"],
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.message).toBe(MATTER_MESSAGE)
    const html = renderToStaticMarkup(
      createElement(mod.CommitteeBrainMatterField, {
        matterId: "",
        onMatterIdChange: () => undefined,
        message: MATTER_MESSAGE,
      })
    )
    expect(html).toContain(MATTER_MESSAGE)
    expect(html).toContain('id="committee-brain-matter"')
    expect(html).toContain('role="alert"')
  })
})

const EMULATORS = HAS_AUTH_FIRESTORE_EMULATORS && HAS_FUNCTIONS_HTTP_EMULATOR

describe.skipIf(!EMULATORS)("PR306-E2E-004 Committee Brain against the Functions emulator", () => {
  beforeEach(() => {
    clearProviderKeysAndInsecureDev()
  })

  afterEach(() => {
    restoreEnv()
  })

  it("a selected matter is not 400 matter_required, and membership and clearance still apply", async () => {
    const firmId = uniq("firm")
    const matterId = uniq("matter")
    await adminDb().collection("firms").doc(firmId).set({ name: "Synthetic Firm", plan: "internal" })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({
        firmId,
        classification: "internal",
        title: "Synthetic recovery suit",
        stage: "pre_filing",
        status: "open",
        createdAt: Timestamp.now(),
      })

    const member = await mintIdToken({
      firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const outsider = await mintIdToken({
      firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const low = await mintIdToken({
      firmId,
      role: "associate",
      clearanceLevel: "public",
    })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${member.uid}`)
      .set({ firmId, matterId, userId: member.uid, classification: "internal" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${low.uid}`)
      .set({ firmId, matterId, userId: low.uid, classification: "public" })

    const post = (token: string) =>
      executeConsoleApiCall(
        { idToken: token, firmId },
        {
          method: "POST",
          path: "/api/p1/committee-brain",
          body: {
            matterId,
            body: "Draft a reply about the synthetic notice.",
            classification: "internal",
            purpose: "summarise",
            partyNames: ["Synthetic Party"],
          },
        }
      )

    const allowed = await post(member.token)
    expect(errorCode(allowed.body)).not.toBe("matter_required")
    expect(allowed.status).not.toBe(400)
    expect(allowed.body).toMatchObject({
      blocked: true,
      usage: { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 },
    })
    expect(["budget_not_set", "no_credentials", "policy_denied"]).toContain(
      (allowed.body as { reason?: string }).reason
    )

    const notMember = await post(outsider.token)
    expect(notMember.status).toBe(403)
    expect(errorCode(notMember.body)).toBe("not_member")

    const clearance = await post(low.token)
    expect(clearance.status).toBe(403)
    expect(errorCode(clearance.body)).toBe("clearance")
  })

  it("Functions returns 400 matter_required for a missing matterId and a blank one", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Synthetic Firm", plan: "internal" })
    const caller = await mintIdToken({
      firmId,
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const postDirect = async (body: Record<string, unknown>) => {
      const response = await fetch(`${functionsApiBaseUrl()}/api/platform/brain/committeeBrain`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${caller.token}`,
          "x-firm-id": firmId,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify(body),
      })
      const text = await response.text()
      let parsed: unknown = text
      try {
        parsed = text ? (JSON.parse(text) as unknown) : null
      } catch {
        parsed = text
      }
      return { status: response.status, body: parsed }
    }
    const fields = {
      firmId,
      body: "Draft a reply about the synthetic notice.",
      classification: "internal",
      purpose: "summarise",
      partyNames: ["Synthetic Party"],
    }
    const missing = await postDirect(fields)
    expect(missing.status).toBe(400)
    expect(errorCode(missing.body)).toBe("matter_required")

    const blank = await postDirect({ ...fields, matterId: "" })
    expect(blank.status).toBe(400)
    expect(errorCode(blank.body)).toBe("matter_required")
  })
})
