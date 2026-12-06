/**
 * The restricted-row label stamp plans a missing classification from the row's matter
 * and raises a stored label that sits below the matter. The test never opens a Firebase project.
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  planRestrictedRowLabelBackfill,
  type RestrictedLabelInput,
  type RestrictedLabelRow,
  type RestrictedLabelStamp,
} from "@/platform/persistence/restrictedRowLabelBackfill"
import {
  assertRestrictedLabelEmulator,
  readRestrictedLabelRows,
  stampRestrictedRowLabel,
} from "../scripts/lib/restrictedRowLabelBackfillAdmin"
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
  it("stamps a missing label from the same-firm matter and raises one stored below it", () => {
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
      { collection: "matter_members", id: "m-priv_b", matterId: "m-priv", classification: "privileged" },
      { collection: "follow_ups", id: "fu-1", matterId: "m-priv", classification: "privileged" },
      { collection: "intimation_register", id: "ir-1", matterId: "m-priv", classification: "privileged" },
    ])
    expect(plan.alreadyLabeled).toEqual([])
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

  it("B05 plans a missing label on propositions and routing_queue from the matter", () => {
    const plan = planRestrictedRowLabelBackfill({
      ...input(),
      propositions: [row("prop-1", { firmId: "firm-a", matterId: "m-priv" })],
      routingQueue: [row("rq-1", { firmId: "firm-a", matterId: "m-priv", classification: null })],
    } as RestrictedLabelInput)
    expect(plan.stamps).toEqual([
      { collection: "propositions", id: "prop-1", matterId: "m-priv", classification: "privileged" },
      { collection: "routing_queue", id: "rq-1", matterId: "m-priv", classification: "privileged" },
    ])
  })

  it("B06 raises a stored label below the matter and leaves one at or above it", () => {
    const plan = planRestrictedRowLabelBackfill(
      input({
        matters: [matter("m-priv", "privileged"), matter("m-in", "internal")],
        matterMembers: [
          row("low", { firmId: "firm-a", matterId: "m-priv", classification: "internal" }),
          row("eq", { firmId: "firm-a", matterId: "m-priv", classification: "privileged" }),
          row("high", { firmId: "firm-a", matterId: "m-in", classification: "privileged" }),
        ],
      })
    )
    expect(plan.stamps).toEqual([
      { collection: "matter_members", id: "low", matterId: "m-priv", classification: "privileged" },
    ])
    expect(plan.alreadyLabeled).toEqual(["matter_members/eq", "matter_members/high"])
  })

  it("skips an unknown non-empty label on a membership, a proposition and a routing row", () => {
    const plan = planRestrictedRowLabelBackfill({
      ...input(),
      matterMembers: [row("odd", { firmId: "firm-a", matterId: "m-priv", classification: "nope" })],
      propositions: [row("prop-odd", { firmId: "firm-a", matterId: "m-priv", classification: "nope" })],
      routingQueue: [row("rq-odd", { firmId: "firm-a", matterId: "m-priv", classification: "nope" })],
    })
    expect(plan.stamps).toEqual([])
    expect(plan.skipped).toEqual(["matter_members/odd", "propositions/prop-odd", "routing_queue/rq-odd"])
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

type PageSnap = { id: string; exists: boolean; data(): unknown }

function pagedDb(docsByName: Record<string, PageSnap[]>) {
  const calls: Array<{ name: string; limit: number | null; after?: string }> = []
  return {
    calls,
    collection(name: string) {
      let limit: number | null = null
      let after: string | undefined
      const query = {
        doc(id: string) {
          return { name, id }
        },
        orderBy() {
          return query
        },
        limit(n: number) {
          limit = n
          return query
        },
        startAfter(cursor: { id: string }) {
          after = cursor.id
          return query
        },
        async get() {
          calls.push({ name, limit, after })
          const docs = docsByName[name] ?? []
          if (limit === null) return { docs, size: docs.length }
          const start = after === undefined ? 0 : docs.findIndex((doc) => doc.id === after) + 1
          const page = docs.slice(start, start + limit)
          return { docs: page, size: page.length }
        },
      }
      return query
    },
    async runTransaction<T>(fn: (tx: {
      get(ref: { name: string; id: string }): Promise<{ exists: boolean; data(): unknown }>
      update(ref: { name: string; id: string }, data: Record<string, unknown>): unknown
    }) => Promise<T>): Promise<T> {
      return fn({
        async get(ref) {
          const data = (docsByName[ref.name] ?? []).find((doc) => doc.id === ref.id)?.data()
          return { exists: data !== undefined, data: () => data }
        },
        update(ref, data) {
          const docs = docsByName[ref.name] ?? []
          const found = docs.find((doc) => doc.id === ref.id)
          if (found) {
            const prev = (found.data() ?? {}) as Record<string, unknown>
            found.data = () => ({ ...prev, ...data })
          }
        },
      })
    },
  }
}

describe("restricted-row label reader", () => {
  it("B07 pages each collection instead of one unbounded read", async () => {
    const propositions = Array.from({ length: 5 }, (_, index) => ({
      id: `prop-${index}`,
      exists: true,
      data: () => ({ firmId: "firm-a", matterId: "m-priv" }),
    }))
    const db = pagedDb({
      matters: [{ id: "m-priv", exists: true, data: () => ({ firmId: "firm-a", classification: "privileged" }) }],
      propositions,
    })
    const loaded = await readRestrictedLabelRows(db as never, 2)
    const propositionReads = db.calls.filter((call) => call.name === "propositions")
    expect(propositionReads.length).toBeGreaterThan(1)
    expect(propositionReads.every((call) => call.limit === 2)).toBe(true)
    expect(loaded.propositions).toHaveLength(5)
  })

  it("B06 the writer raises an under-labelled row and a second write is a no-op", async () => {
    const db = pagedDb({
      matters: [{ id: "m-priv", exists: true, data: () => ({ firmId: "firm-a", classification: "privileged" }) }],
      matter_members: [
        { id: "low", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-priv", classification: "internal" }) },
      ],
    })
    const first = await stampRestrictedRowLabel(db as never, {
      collection: "matter_members",
      id: "low",
      matterId: "m-priv",
      classification: "privileged",
    })
    expect(first).toBe("written")
    const second = await stampRestrictedRowLabel(db as never, {
      collection: "matter_members",
      id: "low",
      matterId: "m-priv",
      classification: "privileged",
    })
    expect(second).toBe("skipped")
  })

  it("the writer skips an unknown label, a higher label, a missing row and a firm mismatch, and writes propositions and routing rows", async () => {
    const unknown = { id: "unknown", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-in", classification: "nope" }) }
    const high = { id: "high", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-in", classification: "privileged" }) }
    const cross = { id: "cross", exists: true, data: () => ({ firmId: "firm-b", matterId: "m-in", classification: "public" }) }
    const proposition = { id: "prop-low", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-in", classification: "public" }) }
    const routing = { id: "rq-low", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-in" }) as Record<string, unknown> }
    const db = pagedDb({
      matters: [{ id: "m-in", exists: true, data: () => ({ firmId: "firm-a", classification: "internal" }) }],
      matter_members: [unknown, high, cross],
      propositions: [proposition],
      routing_queue: [routing],
    })
    const stamp = (collection: "matter_members" | "propositions" | "routing_queue", id: string) =>
      stampRestrictedRowLabel(db as never, { collection, id, matterId: "m-in", classification: "internal" })
    expect(await stamp("matter_members", "unknown")).toBe("skipped")
    expect(await stamp("matter_members", "high")).toBe("skipped")
    expect(await stamp("matter_members", "missing")).toBe("skipped")
    expect(await stamp("matter_members", "cross")).toBe("skipped")
    expect(unknown.data().classification).toBe("nope")
    expect(high.data().classification).toBe("privileged")
    expect(cross.data().classification).toBe("public")
    expect(await stamp("propositions", "prop-low")).toBe("written")
    expect(await stamp("routing_queue", "rq-low")).toBe("written")
    expect(proposition.data().classification).toBe("internal")
    expect(routing.data().classification).toBe("internal")
  })

  it("B08 the script refuses a project that is not the emulator, before it initializes", () => {
    const src = readFileSync(new URL("../scripts/backfill-restricted-row-labels.ts", import.meta.url), "utf8")
    const guard = src.indexOf("assertRestrictedLabelEmulator(")
    const init = src.indexOf("initializeApp(")
    expect(guard).toBeGreaterThan(-1)
    expect(init).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(init)
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "" })).toThrow(/FIRESTORE_EMULATOR_HOST/)
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" })).not.toThrow()
    for (const host of ["   ", "firestore.googleapis.com", "10.0.0.5:8080", "0.0.0.0:8080", "127.0.0.1.evil.com", "example.com:8080"]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).toThrow(/loopback/)
    }
    for (const host of ["localhost:8080", "[::1]:8080", "127.0.0.2:8080"]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).not.toThrow()
    }
  })
})
