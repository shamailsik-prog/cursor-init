/**
 * The Postgres tenant path sets app.firm_id and app.user_id inside the transaction.
 * Values are bound parameters. An absent scope sends empty strings, which the
 * row policies treat as unset.
 */
import { afterEach, describe, expect, it } from "vitest"
import pg from "pg"
import { createPgMasterStore } from "@/platform/p6/masterStore"
import { runWithTenant, withTenantTransaction } from "@/platform/db/tenantSession"
import type { PersistedProposal } from "@/platform/p6/masterStore"

const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const

const savedKeys = new Map<string, string | undefined>()
for (const name of PROVIDER_KEYS) {
  savedKeys.set(name, process.env[name])
  delete process.env[name]
}

afterEach(() => {
  for (const [name, value] of savedKeys) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

type Call = { sql: string; params?: unknown[] }

function recordingPool(): { pool: pg.Pool; calls: Call[] } {
  const calls: Call[] = []
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params })
      if (sql.includes("rolsuper")) return { rows: [{ bypass: false }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    },
    release() {},
  }
  return { pool: { connect: async () => client } as unknown as pg.Pool, calls }
}

function proposal(firmId: string): PersistedProposal {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    firmId,
    sourceModule: "rls-test",
    classification: "internal",
    changeClass: "cosmetic",
    requestedClass: null,
    partition: "mutable",
    entryKey: "clause.rls",
    payload: { wording: "synthetic" },
    proposedBy: "userA",
    status: "pending",
    decidedBy: null,
    decidedKind: null,
    decidedRole: null,
    declassify: false,
    payloadHash: "pending",
  }
}

function tenantCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.sql.includes("set_config"))
}

describe("tenant session on the Postgres path", () => {
  it("sets firm and user inside the p6 transaction as parameters", async () => {
    const { pool, calls } = recordingPool()
    const store = createPgMasterStore(pool)
    await runWithTenant({ firmId: "firmA", userId: "userA" }, () => store.insertProposal(proposal("firmA")))
    const settings = tenantCalls(calls)
    expect(settings).toHaveLength(1)
    expect(settings[0]?.sql).toContain("set_config('app.firm_id'")
    expect(settings[0]?.sql).toContain("set_config('app.user_id'")
    expect(settings[0]?.params).toEqual(["firmA", "userA"])
    const roleAt = calls.findIndex((call) => call.sql === "SET LOCAL ROLE p6_service")
    const settingAt = calls.findIndex((call) => call.sql.includes("set_config"))
    expect(roleAt).toBeGreaterThanOrEqual(0)
    expect(settingAt).toBeGreaterThan(roleAt)
    expect(calls.some((call) => call.sql.includes("firmA"))).toBe(false)
  })

  it("sends empty settings when the caller did not open a tenant scope", async () => {
    const { pool, calls } = recordingPool()
    const store = createPgMasterStore(pool)
    await store.insertProposal(proposal("firmA"))
    expect(tenantCalls(calls)[0]?.params).toEqual(["", ""])
  })

  it("defaults a tenant transaction to app_runtime", async () => {
    const { pool, calls } = recordingPool()
    await withTenantTransaction(pool, { firmId: "firmB", userId: "userB" }, async () => undefined)
    expect(calls.map((call) => call.sql)).toEqual([
      "BEGIN",
      expect.stringContaining("rolsuper"),
      "SET LOCAL ROLE app_runtime",
      expect.stringContaining("set_config"),
      "COMMIT",
    ])
    expect(tenantCalls(calls)[0]?.params).toEqual(["firmB", "userB"])
  })

  it("uses p6_service only when that role is requested", async () => {
    const { pool, calls } = recordingPool()
    await withTenantTransaction(pool, { firmId: "firmB", userId: "userB" }, async () => undefined, "p6_service")
    expect(calls[2]?.sql).toBe("SET LOCAL ROLE p6_service")
    expect(calls.some((call) => call.sql === "SET LOCAL ROLE app_runtime")).toBe(false)
  })

  it("refuses a tenant id that is blank", async () => {
    const { pool } = recordingPool()
    await expect(runWithTenant({ firmId: "  ", userId: "userA" }, async () => undefined)).rejects.toThrow(/firm/)
    await expect(withTenantTransaction(pool, { firmId: "firmA", userId: "" }, async () => undefined)).rejects.toThrow(
      /user/,
    )
  })
})
