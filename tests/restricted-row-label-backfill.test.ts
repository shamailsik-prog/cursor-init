/**
 * The restricted-row label stamp plans a missing classification from the row's matter
 * and leaves a stored label alone. The test never opens a Firebase project.
 */
import { describe, expect, it } from "vitest"
import {
  planRestrictedRowLabelBackfill,
  type RestrictedLabelInput,
  type RestrictedLabelRow,
  type RestrictedLabelStamp,
} from "@/platform/persistence/restrictedRowLabelBackfill"
import { runRestrictedRowLabelBackfill } from "../scripts/lib/restrictedRowLabelBackfillCli"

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

const matter = (id: string, classification: string, firmId = "firm-a"): RestrictedLabelRow => ({
  id,
  data: { firmId, classification },
})

const row = (id: string, data: Record<string, unknown>): RestrictedLabelRow => ({ id, data })

function input(extra: Partial<RestrictedLabelInput> = {}): RestrictedLabelInput {
  return {
    matters: [matter("m-priv", "privileged")],
    matterMembers: [],
    followUps: [],
    intimations: [],
    ...extra,
  }
}

describe("planRestrictedRowLabelBackfill", () => {
  it("stamps a missing label from the same-firm matter and leaves a stored label", () => {
    const plan = planRestrictedRowLabelBackfill(
      input({
        matterMembers: [
          row("m-priv_a", { firmId: "firm-a", matterId: "m-priv" }),
          row("m-priv_b", { firmId: "firm-a", matterId: "m-priv", classification: "confidential" }),
        ],
        followUps: [row("fu-1", { firmId: "firm-a", matterId: "m-priv", classification: null })],
        intimations: [row("ir-1", { firmId: "firm-a", matterId: "m-priv", classification: "" })],
      })
    )
    expect(plan.stamps).toEqual([
      { collection: "matter_members", id: "m-priv_a", matterId: "m-priv", classification: "privileged" },
      { collection: "follow_ups", id: "fu-1", matterId: "m-priv", classification: "privileged" },
      { collection: "intimation_register", id: "ir-1", matterId: "m-priv", classification: "privileged" },
    ])
    expect(plan.alreadyLabeled).toEqual(["matter_members/m-priv_b"])
  })

  it("skips a missing matter, a firm mismatch, a missing matter label and a null matterId", () => {
    const plan = planRestrictedRowLabelBackfill(
      input({
        matters: [matter("m-priv", "privileged"), matter("m-open", ""), matter("m-other", "internal", "firm-b")],
        matterMembers: [
          row("gone", { firmId: "firm-a", matterId: "missing" }),
          row("cross", { firmId: "firm-a", matterId: "m-other" }),
          row("bare", { firmId: "firm-a", matterId: "m-open" }),
          row("loose", { firmId: "firm-a", matterId: null }),
        ],
      })
    )
    expect(plan.stamps).toEqual([])
    expect(plan.skipped).toEqual(["matter_members/gone", "matter_members/cross", "matter_members/bare", "matter_members/loose"])
  })

  it("a second plan of stamped rows writes nothing", () => {
    const first = planRestrictedRowLabelBackfill(
      input({ matterMembers: [row("m-priv_a", { firmId: "firm-a", matterId: "m-priv" })] })
    )
    const stamped = input({
      matterMembers: [row("m-priv_a", { firmId: "firm-a", matterId: "m-priv", classification: first.stamps[0]?.classification })],
    })
    expect(planRestrictedRowLabelBackfill(stamped).stamps).toEqual([])
  })
})

describe("runRestrictedRowLabelBackfill", () => {
  function harness(loaded: RestrictedLabelInput) {
    const writes: RestrictedLabelStamp[] = []
    const lines: string[] = []
    const state = structuredClone(loaded)
    return {
      writes,
      lines,
      state,
      deps: {
        load: async () => state,
        stamp: async (planned: RestrictedLabelStamp) => {
          writes.push(planned)
          const group =
            planned.collection === "matter_members"
              ? state.matterMembers
              : planned.collection === "follow_ups"
                ? state.followUps
                : state.intimations
          const target = group.find((item) => item.id === planned.id)
          if (!target || typeof target.data.classification === "string" && target.data.classification !== "") return "skipped" as const
          target.data = { ...target.data, classification: planned.classification }
          return "written" as const
        },
        log: (line: string) => lines.push(line),
      },
    }
  }

  it("dry-run does not write", async () => {
    const run = harness(input({ followUps: [row("fu-1", { firmId: "firm-a", matterId: "m-priv" })] }))
    expect(await runRestrictedRowLabelBackfill([], run.deps)).toBe(0)
    expect(run.writes).toEqual([])
    expect(run.lines.join("\n")).toContain("dry-run stamps=1")
  })

  it("apply writes once and a second apply writes nothing", async () => {
    const run = harness(
      input({
        matterMembers: [row("m-priv_a", { firmId: "firm-a", matterId: "m-priv" })],
        intimations: [row("ir-1", { firmId: "firm-a", matterId: "m-priv" })],
      })
    )
    expect(await runRestrictedRowLabelBackfill(["--apply"], run.deps)).toBe(0)
    expect(run.writes).toHaveLength(2)
    expect(await runRestrictedRowLabelBackfill(["--apply"], run.deps)).toBe(0)
    expect(run.writes).toHaveLength(2)
    expect(run.lines.at(-1)).toContain("written=0")
  })
})
