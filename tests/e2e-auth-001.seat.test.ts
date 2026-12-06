/**
 * Q21 pins the rules rank map to the shared classification order.
 * U02, U03 and U05 are the openMatter seating refusals (functions/src/d1/matter/seat.ts).
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { CLASSIFICATION_RANKS } from "@/platform/p1/types"
import { seatMemberRefusal } from "../functions/src/d1/matter/seat"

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

function rulesRank(): Record<string, number> {
  const src = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8")
  const match = src.match(/function rank\(c\) \{\s*return \{([^}]+)\}\[c\];\s*\}/)
  if (!match?.[1]) throw new Error("rank(c) is missing from firestore.rules")
  return JSON.parse(`{${match[1].replaceAll("'", '"')}}`) as Record<string, number>
}

const staff = (clearanceLevel?: unknown) => ({
  firmId: "firm-a",
  active: true,
  role: "associate",
  clearanceLevel,
})

describe("E2E-AUTH-001 clearance order and seating", () => {
  it("Q21 pins firestore.rules rank(c) to CLASSIFICATION_RANKS", () => {
    expect(rulesRank()).toEqual({ ...CLASSIFICATION_RANKS })
  })

  it("U02 an under-cleared assignee is assignee_clearance", () => {
    expect(seatMemberRefusal(staff("internal"), "firm-a", "confidential")).toBe("assignee_clearance")
  })

  it("U03 an assignee cleared exactly for the matter is seated", () => {
    expect(seatMemberRefusal(staff("internal"), "firm-a", "internal")).toBeNull()
  })

  it("U05 a missing or unknown clearanceLevel is assignee_clearance", () => {
    expect(seatMemberRefusal(staff(undefined), "firm-a", "internal")).toBe("assignee_clearance")
    expect(seatMemberRefusal(staff("nope"), "firm-a", "internal")).toBe("assignee_clearance")
    expect(seatMemberRefusal({ firmId: "firm-a", active: true, role: "client", clearanceLevel: "internal" }, "firm-a", "internal")).toBe(
      "invalid_member"
    )
  })

  it("U05 an inactive assignee is invalid_member", () => {
    expect(seatMemberRefusal({ ...staff("internal"), active: false }, "firm-a", "internal")).toBe("invalid_member")
    expect(seatMemberRefusal({ ...staff("internal"), active: "yes" }, "firm-a", "internal")).toBe("invalid_member")
  })
})
