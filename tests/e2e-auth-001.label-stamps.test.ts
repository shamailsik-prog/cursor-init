/**
 * The five writers that stamp a new follow-up or intimation copy the matter's label.
 * The matter here is privileged-restricted, so a missing stamp or a hardcoded internal
 * label fails the assertion.
 */
import { afterEach, describe, expect, it } from "vitest"
import { POST as MATTERS } from "@/app/api/d1/matters/route"
import { escalateSilence, notifyAccounts } from "@/platform/p4/intimation"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"
import { recordCaseNumber } from "@/services/d6-1/caseNumber"
import { scheduleLimitationAlerts } from "@/services/d6-1/limitationAlerts"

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
for (const name of PROVIDER_KEYS) delete process.env[name]

afterEach(() => resetRuntimeStoreForTests())

const LABEL = "privileged-restricted"
let n = 0
const idem = () => `e2ea0002-0000-4000-8000-${String(++n).padStart(12, "0")}`

function restrictedMatter() {
  const store = getRuntimeStore()
  const matter = createMatter(store, {
    firmId: "firmA",
    clientId: "client_a",
    title: "restricted stamp",
    courtId: "SHC",
    classification: LABEL,
  })
  return { store, matter }
}

describe("restricted-row label stamps", () => {
  it("notifyAccounts copies the matter label", () => {
    const { store, matter } = restrictedMatter()
    matter.status = "live"
    notifyAccounts(store, matter.id, 1)
    expect(store.intimations.map((row) => row.classification)).toEqual([LABEL])
  })

  it("escalateSilence copies the matter label onto the follow-up", () => {
    const { store, matter } = restrictedMatter()
    matter.status = "live"
    notifyAccounts(store, matter.id, 1)
    escalateSilence(store, matter.id, 1 + 24 * 60 * 60 * 1000)
    const row = store.followUps.find((item) => item.kind === "l4_10_silence")
    expect(row?.classification).toBe(LABEL)
  })

  it("a rejected case number copies the matter label onto the follow-up", () => {
    const { store, matter } = restrictedMatter()
    recordCaseNumber(store, matter.id, "CP 1234", "SHC")
    const row = store.followUps.find((item) => item.kind === "case_number_reject")
    expect(row?.classification).toBe(LABEL)
  })

  it("a limitation diary row copies the matter label", () => {
    const { store, matter } = restrictedMatter()
    scheduleLimitationAlerts(store, {
      firmId: "firmA",
      matterId: matter.id,
      courtId: "LHC",
      forum: "LHC",
      deadline: "2024-06-01",
      article: "7",
    })
    const rows = store.followUps.filter((item) => item.kind === "limitation_alert")
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((item) => item.classification === LABEL)).toBe(true)
  })

  it("confirm_engagement stores the matter label on the intimation", async () => {
    const { store, matter } = restrictedMatter()
    addMember(store, matter.id, "partner_a", "firmA")
    const res = await MATTERS(
      new Request("http://127.0.0.1/api/d1/matters", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idem() },
        body: JSON.stringify({ action: "confirm_engagement", actorId: "partner_a", matterId: matter.id }),
      })
    )
    expect(res.status).toBe(200)
    expect(store.intimations.map((row) => row.classification)).toEqual([LABEL])
  })
})
