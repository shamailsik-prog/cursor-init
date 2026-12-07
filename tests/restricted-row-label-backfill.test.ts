/**
 * The restricted-row label stamp plans a missing classification from the row's matter
 * and raises a stored label that sits below the matter. The test never opens a Firebase project.
 */
import { mkdtempSync, writeFileSync } from "node:fs"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { execFileSync, spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import {
  formatRestrictedRowLabelDryRun,
  planRestrictedRowLabelBackfill,
  restrictedLabelPlanDigest,
  RESTRICTED_ROW_COLLECTIONS,
  type RestrictedLabelCollectionCounts,
  type RestrictedLabelInput,
  type RestrictedLabelRow,
  type RestrictedLabelStamp,
} from "@/platform/persistence/restrictedRowLabelBackfill"
import { assertCleanWorktree, currentMarkerBinding, currentMarkerContext, MARKER_MAX_AGE_MS, MARKER_MAX_AGE_MS_MINUTES } from "../scripts/lib/deployMarkerBinding"
import { recordUsedNonce } from "../scripts/lib/markerNonceLedger"
import {
  assertRealProjectCredential,
  assertRestrictedLabelEmulator,
  REPAIR_TX_BATCH,
  readRestrictedLabelRows,
  stampObservedRepairBatch,
  stampRestrictedRowLabel,
  stampRestrictedRowLabelBatch,
} from "../scripts/lib/restrictedRowLabelBackfillAdmin"
import { runRestrictedRowLabelBackfill } from "../scripts/lib/restrictedRowLabelBackfillCli"
import {
  assessRestrictedLabelMarker,
  loadRestrictedLabelProjects,
  resolveRestrictedLabelTarget,
  writeRestrictedLabelMarker,
  type RestrictedLabelMarker,
  type RestrictedLabelTarget,
} from "../scripts/lib/restrictedRowLabelBackfillTarget"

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

describe("clients, jobs, and observed label collections", () => {
  it("stamps an unlabeled client from its entity and raises it to the strictest matter", () => {
    const plan = planRestrictedRowLabelBackfill(
      input({
        matters: [matter("m-priv", "privileged"), { id: "m-low", data: { firmId: "firm-a", classification: "internal", clientId: "c-1" } }, { id: "m-top", data: { firmId: "firm-a", classification: "privileged", clientId: "c-1" } }],
        clients: [
          row("c-1", { firmId: "firm-a", entityId: "e-1" }),
          row("c-known", { firmId: "firm-a", classification: "privileged" }),
          row("c-orphan", { firmId: "firm-a" }),
        ],
        entities: [row("e-1", { firmId: "firm-a", classification: "internal" })],
      })
    )
    expect(plan.stamps.filter((stamp) => stamp.collection === "clients")).toEqual([
      expect.objectContaining({ id: "c-1", classification: "privileged", entityId: "e-1" }),
    ])
    expect(plan.unlabeled).toEqual(expect.arrayContaining(["clients/c-1", "clients/c-orphan"]))
    expect(plan.alreadyLabeled).toContain("clients/c-known")
    expect(plan.skipped).toContain("clients/c-orphan")
    const stamped = input({
      clients: [row("c-1", { firmId: "firm-a", entityId: "e-1", classification: "privileged" })],
      entities: [row("e-1", { firmId: "firm-a", classification: "internal" })],
      matters: [{ id: "m-top", data: { firmId: "firm-a", classification: "privileged", clientId: "c-1" } }],
    })
    expect(planRestrictedRowLabelBackfill(stamped).stamps).toEqual([])
  })

  it("fills a job matterId from the document and leaves document_versions and committee_outputs unwritten", () => {
    const plan = planRestrictedRowLabelBackfill(
      input({
        documents: [row("d-1", { firmId: "firm-a", matterId: "m-priv", classification: "internal" })],
        jobs: [
          row("j-legacy", { firmId: "firm-a", documentId: "d-1", classification: "internal" }),
          row("j-set", { firmId: "firm-a", documentId: "d-1", matterId: "m-priv", classification: "privileged" }),
        ],
        documentVersions: [
          row("v-ok", { firmId: "firm-a", documentId: "d-1", matterId: "m-priv", classification: "privileged" }),
          row("v-open", { firmId: "firm-a", documentId: "d-1", matterId: "m-priv" }),
        ],
        committeeOutputs: [row("co-ok", { firmId: "firm-a", matterId: "m-priv", classification: "internal" })],
      })
    )
    expect(plan.stamps.filter((stamp) => stamp.collection === "jobs")).toEqual([
      expect.objectContaining({ id: "j-legacy", classification: "privileged", setMatterId: "m-priv" }),
    ])
    expect(plan.stamps.some((stamp) => stamp.id === "v-open" || stamp.id === "co-ok")).toBe(false)
    expect(plan.observed.document_versions).toEqual({ unlabeled: 1, labeled: 1 })
    expect(plan.observed.committee_outputs).toEqual({ unlabeled: 0, labeled: 1 })
    const text = formatRestrictedRowLabelDryRun(plan)
    expect(text).toContain("unlabeled document_versions=1 labeled=1")
    expect(text).toContain("unlabeled committee_outputs=0 labeled=1")
    expect(text).toContain("unlabeled jobs=0")
    const lines = plan.stamps
    const again = planRestrictedRowLabelBackfill(
      input({
        documents: [row("d-1", { firmId: "firm-a", matterId: "m-priv", classification: "internal" })],
        jobs: [row("j-legacy", { firmId: "firm-a", documentId: "d-1", matterId: "m-priv", classification: "privileged" })],
      })
    )
    expect(again.stamps).toEqual([])
    expect(lines[0]?.setMatterId).toBe("m-priv")
  })
})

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
        if (!target || (typeof target.data.classification === "string" && target.data.classification !== "")) return "skipped" as const
        target.data = { ...target.data, classification: planned.classification }
        return "written" as const
      },
      log: (line: string) => lines.push(line),
    },
  }
}

describe("runRestrictedRowLabelBackfill", () => {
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

  it("exits 1 when a row cannot be labelled, and --expect-zero exits 1 while a stamp remains", async () => {
    const unknown = harness(input({ followUps: [row("fu-x", { firmId: "firm-a", matterId: "m-priv", classification: "not-a-label" })] }))
    expect(await runRestrictedRowLabelBackfill([], unknown.deps)).toBe(1)
    expect(unknown.writes).toEqual([])
    expect(unknown.lines.at(-1)).toContain("summary")
    expect(unknown.lines.at(-1)).toContain("skipped=1")

    const pending = harness(input({ followUps: [row("fu-1", { firmId: "firm-a", matterId: "m-priv" })] }))
    expect(await runRestrictedRowLabelBackfill([], pending.deps)).toBe(0)
    expect(await runRestrictedRowLabelBackfill(["--expect-zero"], pending.deps)).toBe(1)
    expect(pending.lines.at(-1)).toContain("stamps=1")
  })

  it("a resume cursor does not certify the rows it skipped", async () => {
    const members = ["a", "b"].map((id) => row(id, { firmId: "firm-a", matterId: "m-priv", classification: "internal" }))
    const run = harness(input({ matterMembers: members }))
    const recorded: RestrictedLabelMarker[] = []
    const code = await runRestrictedRowLabelBackfill(
      ["--project", "sikander-legal-os-stg", "--resume-after", "matter_members/a"],
      { ...run.deps, recordMarker: (marker) => recorded.push(marker) },
      { target: { mode: "project", projectId: "sikander-legal-os-stg", production: false } }
    )
    expect(code).toBe(0)
    expect(run.lines.at(-1)).toContain("stamps=2")
    expect(recorded[0]?.pending).toBe(2)
    expect(assessRestrictedLabelMarker(JSON.stringify(recorded[0]), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "pending",
    })
    expect(
      await runRestrictedRowLabelBackfill(["--resume-after", "matter_members/a", "--expect-zero"], run.deps)
    ).toBe(1)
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

  it("B08 the script resolves the target before it initializes", () => {
    const src = readFileSync(new URL("../scripts/backfill-restricted-row-labels.ts", import.meta.url), "utf8")
    const resolver = readFileSync(new URL("../scripts/lib/restrictedRowLabelBackfillTarget.ts", import.meta.url), "utf8")
    const resolveAt = src.indexOf("resolveRestrictedLabelTarget(")
    const confirmAt = src.indexOf("assertRestrictedLabelApplyConfirmed(")
    const init = src.indexOf("initializeApp(")
    expect(resolveAt).toBeGreaterThan(-1)
    expect(confirmAt).toBeGreaterThan(resolveAt)
    expect(init).toBeGreaterThan(confirmAt)
    expect(resolver.indexOf("assertRestrictedLabelEmulator(")).toBeGreaterThan(-1)
    expect(resolver.indexOf("assertRestrictedLabelEmulator(")).toBeLessThan(resolver.indexOf('return { mode: "emulator" }'))
    expect(src.indexOf("assertRealProjectCredential(")).toBeGreaterThan(confirmAt)
    const cleanAt = src.indexOf("assertCleanWorktree(")
    expect(cleanAt).toBeGreaterThan(src.indexOf("assertRealProjectCredential("))
    expect(cleanAt).toBeLessThan(init)
    expect(src).not.toContain("applicationDefault(")
    const checkerSrc = readFileSync(new URL("../scripts/check-restricted-label-marker.ts", import.meta.url), "utf8")
    const convertCheckerSrc = readFileSync(new URL("../scripts/check-convert-copy-marker.ts", import.meta.url), "utf8")
    expect(checkerSrc).not.toContain("resolveRestrictedLabelTarget")
    expect(convertCheckerSrc).not.toContain("resolveRestrictedLabelTarget")
    const credentialSrc = readFileSync(new URL("../scripts/lib/firestoreAdminOptions.ts", import.meta.url), "utf8")
    expect(credentialSrc.indexOf("applicationDefault(")).toBeGreaterThan(credentialSrc.indexOf("--allow-adc"))
    expect(credentialSrc).toContain("cert(")
    const runbook = readFileSync(new URL("../scripts/staging-deploy-runbook.sh", import.meta.url), "utf8")
    const rules = runbook.slice(runbook.indexOf("firestore-rules)"))
    const checkerAt = rules.indexOf("check-restricted-label-marker.ts")
    const echoAt = rules.indexOf("re-dry-run is 0")
    expect(checkerAt).toBeGreaterThan(-1)
    expect(echoAt).toBeGreaterThan(checkerAt)
    expect(rules.slice(checkerAt, echoAt)).not.toContain("--static")
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "" })).toThrow(/FIRESTORE_EMULATOR_HOST/)
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" })).not.toThrow()
    for (const host of ["   ", "firestore.googleapis.com", "10.0.0.5:8080", "0.0.0.0:8080", "127.0.0.1.evil.com", "example.com:8080"]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).toThrow(/loopback/)
    }
    for (const host of ["localhost:8080", "[::1]:8080"]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).not.toThrow()
    }
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.2:8080" })).toThrow(/loopback/)
    expect(() =>
      assertRestrictedLabelEmulator({
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        GOOGLE_APPLICATION_CREDENTIALS: "/tmp/not-read.json",
      })
    ).toThrow(/credential/)
  })

  it("U17: a dotted host is loopback only when it has four octets", () => {
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" })).not.toThrow()
    for (const host of ["127.0.0:8080", "127.1:8080", "127.0.0.1.1:8080", "127.0.0.1.8:8080"]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).toThrow(/loopback/)
    }
  })

  it("U20: an octet above 255 or a non-decimal octet is not loopback", () => {
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.255.255.255:8080" })).toThrow(/loopback/)
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" })).not.toThrow()
    for (const host of [
      "127.0.0.256:8080",
      "127.0.0.999:8080",
      "127.0.0.1e2:8080",
      "127.0..1:8080",
      "127.0.0.0255:8080",
      "127.0.0.1:8080abc",
      "127.0.0.1:",
    ]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).toThrow(/loopback/)
    }
  })

  it("U21: localhost and ::1 match the whole host, not a prefix or suffix", () => {
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "LOCALHOST:8080" })).not.toThrow()
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "::1:8080" })).not.toThrow()
    expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "  127.0.0.1:8080" })).not.toThrow()
    expect(() =>
      assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_JSON: "{}" })
    ).not.toThrow()
    expect(() =>
      assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_TOKEN: "tok" })
    ).not.toThrow()
    expect(() =>
      assertRestrictedLabelEmulator({
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        GCLOUD_PROJECT: "sikander-legal-os-stg",
      })
    ).toThrow(/non-demo/)
    expect(() =>
      assertRestrictedLabelEmulator({
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-legal-os-prod" }),
      })
    ).toThrow(/non-demo/)
    expect(() =>
      assertRestrictedLabelEmulator({
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        GCLOUD_PROJECT: "demo-sikander",
        FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-sikander" }),
      })
    ).not.toThrow()
    expect(() => assertRealProjectCredential({ FIREBASE_TOKEN: "tok" })).toThrow(/explicit credential/)
    expect(() => assertRealProjectCredential({ FIREBASE_SERVICE_ACCOUNT_JSON: "{}" })).toThrow(/explicit credential/)
    expect(() => assertRealProjectCredential({ CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE: "/tmp/adc.json" })).toThrow(
      /explicit credential/
    )
    expect(() => assertRealProjectCredential({ GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json" })).not.toThrow()
    expect(() => assertRealProjectCredential({}, ["--allow-adc"])).not.toThrow()
    expect(() =>
      assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", GOOGLE_APPLICATION_CREDENTIALS: "   " })
    ).not.toThrow()
    for (const host of [
      "localhost.evil.com:8080",
      "evil.localhost:8080",
      "notlocalhost:8080",
      "localhost.:8080",
      "[2001:db8::1]:8080",
      "[::1%lo0]:8080",
      "[::ffff:127.0.0.1]:8080",
    ]) {
      expect(() => assertRestrictedLabelEmulator({ FIRESTORE_EMULATOR_HOST: host })).toThrow(/loopback/)
    }
  })
})

function zeroCounts(): RestrictedLabelCollectionCounts {
  return Object.fromEntries(
    RESTRICTED_ROW_COLLECTIONS.map((name) => [name, { change: 0, alreadyLabeled: 0, skipped: 0 }])
  ) as RestrictedLabelCollectionCounts
}

function markerFor(
  projectId: string,
  kind: RestrictedLabelMarker["kind"],
  pending: number,
  mode: RestrictedLabelMarker["mode"] = "project"
): RestrictedLabelMarker {
  const byCollection = zeroCounts()
  if (pending > 0) byCollection.matter_members.change = pending
  const empty = planRestrictedRowLabelBackfill({
    matters: [],
    matterMembers: [],
    followUps: [],
    intimations: [],
  })
  return {
    kind,
    mode,
    projectId,
    pending,
    written: kind === "restricted-row-label-apply" ? pending : 0,
    skipped: 0,
    unlabeled: 0,
    batches: kind === "restricted-row-label-apply" && pending > 0 ? 1 : 0,
    byCollection,
    ...currentMarkerBinding(restrictedLabelPlanDigest(empty)),
  }
}

describe("real-project restricted-row label gate", () => {
  const projects = loadRestrictedLabelProjects()
  const stagingId = "sikander-legal-os-stg"
  const productionId = "sikander-legal-os-prod"

  it("allowlist is the manifest staging id, and production is a separate id", () => {
    expect(projects.staging).toEqual([stagingId])
    expect(projects.production).toEqual([productionId])
  })

  it("dry-run reports a count per collection and writes nothing", async () => {
    const run = harness(
      input({
        matterMembers: [row("m-priv_a", { firmId: "firm-a", matterId: "m-priv" })],
        followUps: [row("fu-1", { firmId: "firm-a", matterId: "m-priv", classification: "privileged" })],
      })
    )
    const recorded: RestrictedLabelMarker[] = []
    expect(
      await runRestrictedRowLabelBackfill(["--project", stagingId], {
        ...run.deps,
        recordMarker: (marker) => recorded.push(marker),
      }, { target: { mode: "project", projectId: stagingId, production: false } })
    ).toBe(0)
    expect(run.writes).toEqual([])
    expect(run.lines.join("\n")).toContain("collection matter_members change=1 alreadyLabeled=0 skipped=0")
    expect(run.lines.join("\n")).toContain("collection follow_ups change=0 alreadyLabeled=1 skipped=0")
    expect(run.lines.join("\n")).toContain("collection propositions change=0 alreadyLabeled=0 skipped=0")
    expect(recorded[0]?.kind).toBe("restricted-row-label-verify")
    expect(recorded[0]?.pending).toBe(1)
    expect(recorded[0]?.mode).toBe("project")
  })

  it("refuses a real project that is not staging, and production without its flag", () => {
    const env = { FIRESTORE_EMULATOR_HOST: "" }
    expect(() => resolveRestrictedLabelTarget([], env, projects)).toThrow(/--project/)
    for (const projectId of [`${stagingId}-evil`, stagingId.slice(0, -1), `${stagingId} `, "demo-sikander", productionId]) {
      expect(() => resolveRestrictedLabelTarget(["--project", projectId], env, projects)).toThrow(/allowlist|production/)
    }
    expect(resolveRestrictedLabelTarget(["--project", stagingId], env, projects)).toEqual({
      mode: "project",
      projectId: stagingId,
      production: false,
    })
    expect(
      resolveRestrictedLabelTarget(["--project", productionId, "--allow-production"], env, projects)
    ).toEqual({ mode: "project", projectId: productionId, production: true })
  })

  it("a loopback emulator stays emulator mode even when --project names staging", () => {
    expect(
      resolveRestrictedLabelTarget(["--project", stagingId, "--apply"], { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" }, projects)
    ).toEqual({ mode: "emulator" })
    expect(() =>
      resolveRestrictedLabelTarget(["--project", stagingId], { FIRESTORE_EMULATOR_HOST: "10.1.2.3:8080" }, projects)
    ).toThrow(/loopback/)
  })

  it("real-project apply refuses a confirmation that is not the project id and does not load or stamp", async () => {
    let loaded = 0
    const target: RestrictedLabelTarget = { mode: "project", projectId: stagingId, production: false }
    const deps = {
      load: async () => {
        loaded += 1
        return input()
      },
      stamp: async () => "written" as const,
    }
    await expect(runRestrictedRowLabelBackfill(["--apply", "--project", stagingId], deps, { target })).rejects.toThrow(/confirm/)
    await expect(
      runRestrictedRowLabelBackfill(["--apply", "--project", stagingId, "--confirm", `${stagingId}-x`], deps, { target })
    ).rejects.toThrow(/confirm/)
    await expect(
      runRestrictedRowLabelBackfill(["--apply", "--confirm", stagingId.toUpperCase(), "--project", stagingId], deps, { target })
    ).rejects.toThrow(/confirm/)
    expect(loaded).toBe(0)
  })

  it("real-project apply with the confirmation token batches writes, logs each batch, and records a marker", async () => {
    const members = ["c", "a", "b"].map((id) => row(id, { firmId: "firm-a", matterId: "m-priv" }))
    const run = harness(input({ matterMembers: members }))
    const recorded: RestrictedLabelMarker[] = []
    const target: RestrictedLabelTarget = { mode: "project", projectId: stagingId, production: false }
    expect(
      await runRestrictedRowLabelBackfill(
        ["--apply", "--project", stagingId, "--confirm", stagingId],
        { ...run.deps, recordMarker: (marker) => recorded.push(marker) },
        { target, batchSize: 2 }
      )
    ).toBe(0)
    expect(run.writes.map((item) => item.id)).toEqual(["a", "b", "c"])
    const audit = run.lines.filter((line) => line.includes("audit batch="))
    expect(audit).toHaveLength(2)
    expect(audit[0]).toContain("batch=1 size=2")
    expect(audit[0]).toContain("resumeAfter=matter_members/b")
    expect(audit[1]).toContain("resumeAfter=matter_members/c")
    expect(recorded[0]?.kind).toBe("restricted-row-label-apply")
    expect(recorded[0]?.mode).toBe("project")
    expect(recorded[0]?.pending).toBe(0)
    expect(recorded[0]?.written).toBe(3)
    expect(assessRestrictedLabelMarker(JSON.stringify(recorded[0]), stagingId)).toEqual({ ok: false, reason: "kind" })
  })

  it("resume skips the reported prefix, and a failed batch does not record a marker", async () => {
    const members = ["a", "b", "c"].map((id) => row(id, { firmId: "firm-a", matterId: "m-priv" }))
    const resumed = harness(input({ matterMembers: members }))
    const target: RestrictedLabelTarget = { mode: "project", projectId: stagingId, production: false }
    const resumeMarkers: RestrictedLabelMarker[] = []
    await runRestrictedRowLabelBackfill(
      ["--apply", "--confirm", stagingId, "--resume-after", "matter_members/a"],
      { ...resumed.deps, recordMarker: (marker) => resumeMarkers.push(marker) },
      { target, batchSize: 10 }
    )
    expect(resumed.writes.map((item) => item.id)).toEqual(["b", "c"])
    expect(resumeMarkers[0]?.pending).toBe(1)

    const failed = harness(input({ matterMembers: members }))
    const recorded: RestrictedLabelMarker[] = []
    await expect(
      runRestrictedRowLabelBackfill(
        ["--apply", "--confirm", stagingId],
        {
          ...failed.deps,
          recordMarker: (marker) => recorded.push(marker),
          stampBatch: async (batch) => {
            if (batch[0]?.id === "b") throw new Error("stopped")
            return { written: batch.length, skipped: 0 }
          },
        },
        { target, batchSize: 1 }
      )
    ).rejects.toThrow(/stopped/)
    expect(recorded).toEqual([])
    expect(failed.lines.some((line) => line.includes("resumeAfter=matter_members/a"))).toBe(true)
  })

  it("a second apply is a no-op batch and an emulator marker does not authorise rules", async () => {
    const run = harness(input({ matterMembers: [row("m-priv_a", { firmId: "firm-a", matterId: "m-priv" })] }))
    const target: RestrictedLabelTarget = { mode: "emulator" }
    const recorded: RestrictedLabelMarker[] = []
    await runRestrictedRowLabelBackfill(["--apply", "--project", stagingId], { ...run.deps, recordMarker: (marker) => recorded.push(marker) }, { target })
    expect(await runRestrictedRowLabelBackfill(["--apply"], run.deps, { target })).toBe(0)
    expect(run.lines.at(-1)).toContain("written=0")
    expect(run.lines.some((line) => line.includes("audit batch=0"))).toBe(true)
    expect(assessRestrictedLabelMarker(JSON.stringify(recorded[0]), stagingId)).toEqual({ ok: false, reason: "mode" })
    const verify = markerFor(stagingId, "restricted-row-label-verify", 2)
    expect(assessRestrictedLabelMarker(JSON.stringify(verify), stagingId)).toEqual({ ok: false, reason: "pending" })
    const clear = markerFor(stagingId, "restricted-row-label-verify", 0)
    expect(
      assessRestrictedLabelMarker(JSON.stringify(clear), {
        ...currentMarkerContext(),
        projectId: stagingId,
        live: { pending: 0, skipped: 0, unlabeled: 0, planDigest: clear.planDigest },
      }).ok
    ).toBe(true)
    expect(assessRestrictedLabelMarker(JSON.stringify(clear), stagingId)).toEqual({ ok: false, reason: "commit" })
    expect(
      assessRestrictedLabelMarker(JSON.stringify(clear), { ...currentMarkerContext(), projectId: stagingId })
    ).toEqual({ ok: false, reason: "live" })
    expect(assessRestrictedLabelMarker(JSON.stringify({ ...clear, projectId: productionId }), stagingId)).toEqual({
      ok: false,
      reason: "project",
    })
    expect(assessRestrictedLabelMarker("{", stagingId)).toEqual({ ok: false, reason: "parse" })
    expect(assessRestrictedLabelMarker(JSON.stringify({ ...clear, pending: "0" }), stagingId)).toEqual({
      ok: false,
      reason: "shape",
    })
  })

  it("the batch writer raises under-labelled rows and leaves the rest", async () => {
    const low = { id: "low", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-priv", classification: "internal" }) }
    const high = { id: "high", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-priv", classification: "privileged" }) }
    const db = pagedDb({
      matters: [{ id: "m-priv", exists: true, data: () => ({ firmId: "firm-a", classification: "privileged" }) }],
      matter_members: [low, high],
    })
    const first = await stampRestrictedRowLabelBatch(db as never, [
      { collection: "matter_members", id: "low", matterId: "m-priv", classification: "privileged" },
      { collection: "matter_members", id: "high", matterId: "m-priv", classification: "privileged" },
    ])
    expect(first).toEqual({ written: 1, skipped: 1 })
    expect(low.data().classification).toBe("privileged")
    expect(high.data().classification).toBe("privileged")
    const second = await stampRestrictedRowLabel(db as never, {
      collection: "matter_members",
      id: "low",
      matterId: "m-priv",
      classification: "privileged",
    })
    expect(second).toBe("skipped")
  })

  it("the batch writer fills a job matterId from the document and does not invent a version label", async () => {
    const job = { id: "j-legacy", exists: true, data: () => ({ firmId: "firm-a", documentId: "d-1", classification: "internal" }) }
    const version = { id: "v-open", exists: true, data: () => ({ firmId: "firm-a", documentId: "d-1" }) }
    const db = pagedDb({
      matters: [{ id: "m-priv", exists: true, data: () => ({ firmId: "firm-a", classification: "privileged" }) }],
      documents: [{ id: "d-1", exists: true, data: () => ({ firmId: "firm-a", matterId: "m-priv", classification: "internal" }) }],
      jobs: [job],
      document_versions: [version],
    })
    const planned = {
      collection: "jobs" as const,
      id: "j-legacy",
      matterId: "m-priv",
      classification: "privileged" as const,
      documentId: "d-1",
      setMatterId: "m-priv" as const,
    }
    expect(await stampRestrictedRowLabelBatch(db as never, [planned])).toEqual({ written: 1, skipped: 0 })
    expect(job.data()).toMatchObject({ classification: "privileged", matterId: "m-priv" })
    expect(version.data()).toEqual({ firmId: "firm-a", documentId: "d-1" })
    expect(await stampRestrictedRowLabelBatch(db as never, [planned])).toEqual({ written: 0, skipped: 1 })
  })

  it("the process refuses a bad project and a bad confirmation before it can open a client", () => {
    const tsx = path.join(process.cwd(), "node_modules/.bin/tsx")
    const script = path.join(process.cwd(), "scripts/backfill-restricted-row-labels.ts")
    const env = { PATH: process.env.PATH, HOME: process.env.HOME }
    const refused = spawnSync(tsx, [script, "--project", "not-a-project"], { cwd: process.cwd(), env, encoding: "utf8", timeout: 20_000 })
    expect(refused.status).not.toBe(0)
    expect(`${refused.stdout ?? ""}\n${refused.stderr ?? ""}`).toContain("allowlist")
    const production = spawnSync(tsx, [script, "--project", productionId, "--apply", "--confirm", productionId], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(production.status).not.toBe(0)
    expect(`${production.stdout ?? ""}\n${production.stderr ?? ""}`).toContain("production")
    const confirm = spawnSync(tsx, [script, "--project", stagingId, "--apply", "--confirm", "other"], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(confirm.status).not.toBe(0)
    expect(`${confirm.stdout ?? ""}\n${confirm.stderr ?? ""}`).toContain("confirm")
    const dir = mkdtempSync(path.join(tmpdir(), "rlabel-marker-"))
    const file = path.join(dir, "marker.json")
    const checker = path.join(process.cwd(), "scripts/check-restricted-label-marker.ts")
    writeRestrictedLabelMarker(file, markerFor(stagingId, "restricted-row-label-apply", 0))
    const applyMarker = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(applyMarker.status).not.toBe(0)
    expect(`${applyMarker.stdout ?? ""}\n${applyMarker.stderr ?? ""}`).toContain("kind")
    writeRestrictedLabelMarker(file, markerFor(stagingId, "restricted-row-label-verify", 0))
    const checked = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(checked.status).not.toBe(0)
    const checkedText = `${checked.stdout ?? ""}\n${checked.stderr ?? ""}`
    expect(checkedText).toContain("credential")
    expect(checkedText).not.toMatch(/metadata\.google|169\.254\.169\.254/)
    expect(() => assertRealProjectCredential(env)).toThrow(/explicit credential/)

    const productionDry = spawnSync(tsx, [script, "--project", productionId, "--allow-production"], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(productionDry.status).not.toBe(0)
    expect(`${productionDry.stdout ?? ""}\n${productionDry.stderr ?? ""}`).toContain("confirm")
    expect(`${productionDry.stdout ?? ""}\n${productionDry.stderr ?? ""}`).not.toMatch(/metadata\.google|169\.254\.169\.254/)

    const emulatorHost = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env: { ...env, FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088" },
      encoding: "utf8",
      timeout: 20_000,
    })
    const emulatorText = `${emulatorHost.stdout ?? ""}\n${emulatorHost.stderr ?? ""}`
    expect(emulatorHost.status, emulatorText).not.toBe(0)
    expect(emulatorText).toContain("marker refused: emulator")
    expect(emulatorText).not.toContain("re-dry-run is 0")
    expect(emulatorText).not.toMatch(/metadata\.google|169\.254\.169\.254/)

    const authHost = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env: { ...env, FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:19099" },
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(`${authHost.stdout ?? ""}\n${authHost.stderr ?? ""}`).toContain("marker refused: emulator")

    const storageHost = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env: { ...env, FIREBASE_STORAGE_EMULATOR_HOST: "127.0.0.1:19199" },
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(`${storageHost.stdout ?? ""}\n${storageHost.stderr ?? ""}`).toContain("marker refused: emulator")

    const replayNonce = JSON.parse(readFileSync(file, "utf8")) as { nonce: string }
    recordUsedNonce(file, replayNonce.nonce)
    const replay = spawnSync(tsx, [checker, "--project", stagingId, "--marker", file], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 20_000,
    })
    const replayText = `${replay.stdout ?? ""}\n${replay.stderr ?? ""}`
    expect(replay.status, replayText).not.toBe(0)
    expect(replayText).toContain("marker refused: nonce")
    expect(replayText).not.toMatch(/metadata\.google|169\.254\.169\.254/)
  })
})

describe("verify marker attacks", () => {
  const projectId = "sikander-legal-os-stg"
  const nowMs = Date.parse("2026-06-01T00:00:00.000Z")

  function bound(overrides: Partial<RestrictedLabelMarker> = {}): RestrictedLabelMarker {
    const marker = markerFor(projectId, "restricted-row-label-verify", 0)
    return { ...marker, recordedAt: new Date(nowMs).toISOString(), ...overrides }
  }

  function context(marker: RestrictedLabelMarker, live?: { pending: number; skipped: number; unlabeled: number; planDigest: string }) {
    return {
      projectId,
      commitSha: marker.commitSha,
      rulesSha256: marker.rulesSha256,
      nowMs,
      live,
    }
  }

  it("P0 a hand-written marker is refused", () => {
    const handwritten = JSON.stringify({
      kind: "restricted-row-label-verify",
      mode: "project",
      projectId,
      pending: 0,
      written: 0,
      skipped: 0,
      unlabeled: 0,
      batches: 0,
      byCollection: zeroCounts(),
    })
    expect(assessRestrictedLabelMarker(handwritten, context(bound()))).toEqual({ ok: false, reason: "shape" })
  })

  it("A2 a marker dated 2020 is refused", () => {
    const marker = bound({ recordedAt: "2020-01-01T00:00:00.000Z" })
    expect(
      assessRestrictedLabelMarker(JSON.stringify(marker), context(marker, { pending: 0, skipped: 0, unlabeled: 0, planDigest: marker.planDigest }))
    ).toEqual({ ok: false, reason: "age" })
  })

  it("refuses a rules-hash mismatch, a commit mismatch, a stale age, and a forged nonce", () => {
    const marker = bound()
    const live = { pending: 0, skipped: 0, unlabeled: 0, planDigest: marker.planDigest }
    expect(assessRestrictedLabelMarker(JSON.stringify({ ...marker, rulesSha256: "b".repeat(64) }), context(marker, live))).toEqual({
      ok: false,
      reason: "rules",
    })
    expect(assessRestrictedLabelMarker(JSON.stringify({ ...marker, commitSha: "a".repeat(40) }), context(marker, live))).toEqual({
      ok: false,
      reason: "commit",
    })
    expect(assessRestrictedLabelMarker(JSON.stringify({ ...marker, nonce: "forged" }), context(marker, live))).toEqual({
      ok: false,
      reason: "nonce",
    })
    const atLimit = bound({ recordedAt: new Date(nowMs - MARKER_MAX_AGE_MS).toISOString() })
    expect(assessRestrictedLabelMarker(JSON.stringify(atLimit), { ...context(atLimit), live })).toEqual({ ok: true })
    const past = bound({ recordedAt: new Date(nowMs - MARKER_MAX_AGE_MS - 1).toISOString() })
    expect(assessRestrictedLabelMarker(JSON.stringify(past), { ...context(past), live })).toEqual({ ok: false, reason: "age" })
    const future = bound({ recordedAt: new Date(nowMs + 1_000).toISOString() })
    expect(assessRestrictedLabelMarker(JSON.stringify(future), { ...context(future), live })).toEqual({ ok: false, reason: "age" })
    for (const recordedAt of ["2026-06-01", "2026-06-01T00:00:00", "2026-06-01 00:00:00Z", "not-a-date"]) {
      const malformed = bound({ recordedAt })
      expect(assessRestrictedLabelMarker(JSON.stringify(malformed), { ...context(malformed), live })).toEqual({
        ok: false,
        reason: "age",
      })
    }
    expect(MARKER_MAX_AGE_MS_MINUTES).toBe(30)
    expect(MARKER_MAX_AGE_MS).toBe(MARKER_MAX_AGE_MS_MINUTES * 60 * 1000)
    expect(MARKER_MAX_AGE_MS).not.toBe(30 * 24 * 60 * 60 * 1000)
  })

  it("A8 six new unlabeled rows after a clean marker fail the live re-run", () => {
    const marker = bound()
    expect(
      assessRestrictedLabelMarker(JSON.stringify(marker), context(marker, { pending: 6, skipped: 0, unlabeled: 6, planDigest: "c".repeat(64) }))
    ).toEqual({ ok: false, reason: "live" })
    expect(
      assessRestrictedLabelMarker(JSON.stringify(marker), context(marker, { pending: 0, skipped: 0, unlabeled: 0, planDigest: "c".repeat(64) }))
    ).toEqual({ ok: false, reason: "digest" })
  })
})

describe("repair unlabeled document_versions and committee_outputs", () => {
  it("dry-run then apply fills a label from the document and matter, and leaves a row with no source", async () => {
    const loaded = input({
      documents: [row("d-1", { firmId: "firm-a", matterId: "m-priv", classification: "internal" })],
      documentVersions: [row("v-open", { firmId: "firm-a", documentId: "d-1" }), row("v-orphan", { firmId: "firm-a" })],
      committeeOutputs: [row("co-open", { firmId: "firm-a", matterId: "m-priv" })],
    })
    const idle = planRestrictedRowLabelBackfill(loaded)
    expect(idle.repairStamps).toEqual([])
    expect(idle.observed.document_versions.unlabeled).toBe(2)
    const plan = planRestrictedRowLabelBackfill(loaded, { repairObserved: true })
    expect(plan.repairStamps).toEqual([
      expect.objectContaining({ collection: "document_versions", id: "v-open", classification: "privileged" }),
      expect.objectContaining({ collection: "committee_outputs", id: "co-open", classification: "privileged" }),
    ])
    expect(plan.observed.document_versions.unlabeled).toBe(1)
    expect(plan.unlabeled).toContain("document_versions/v-orphan")
    const run = harness(loaded)
    const repaired: string[] = []
    expect(
      await runRestrictedRowLabelBackfill(["--repair-observed", "--apply"], {
        ...run.deps,
        stampRepair: async (stamps) => {
          repaired.push(...stamps.map((stamp) => stamp.id))
          return { written: stamps.length, skipped: 0 }
        },
      })
    ).toBe(1)
    expect(repaired).toEqual(["v-open", "co-open"])
  })

  it("repair batches are resumable and a later batch does not roll back an earlier one", async () => {
    const loaded = input({
      documents: [
        row("d-1", { firmId: "firm-a", matterId: "m-priv", classification: "internal" }),
        row("d-2", { firmId: "firm-a", matterId: "m-priv", classification: "internal" }),
      ],
      documentVersions: [
        row("v-1", { firmId: "firm-a", documentId: "d-1" }),
        row("v-2", { firmId: "firm-a", documentId: "d-2" }),
      ],
    })
    const sizes: number[] = []
    const run = harness(loaded)
    await expect(
      runRestrictedRowLabelBackfill(["--repair-observed", "--apply"], {
        ...run.deps,
        stampRepair: async (stamps) => {
          sizes.push(stamps.length)
          if (stamps.some((stamp) => stamp.id === "v-2")) throw new Error("repair batch failed")
          return { written: stamps.length, skipped: 0 }
        },
      }, { repairBatchSize: 1 })
    ).rejects.toThrow(/repair batch failed/)
    expect(sizes).toEqual([1, 1])
    expect(run.lines.some((line) => line.includes("resumeAfter=document_versions/v-1"))).toBe(true)
    expect(run.lines.some((line) => line.includes("resumeAfter=document_versions/v-2"))).toBe(false)
  })
})

describe("repair transaction", () => {
  it("re-reads the row and skips a label that is already stored", async () => {
    const updates: string[] = []
    const rows: Record<string, Record<string, unknown>> = {
      "v-kept": { firmId: "firm-a", documentId: "d-1", classification: "internal" },
      "v-same": { firmId: "firm-a", documentId: "d-1", classification: "privileged" },
      "v-open": { firmId: "firm-a", documentId: "d-1" },
    }
    const db = {
      collection(name: string) {
        return { doc(id: string) { return { name, id } } }
      },
      async runTransaction<T>(fn: (tx: {
        get(ref: { name: string; id: string }): Promise<{ exists: boolean; data(): unknown }>
        update(ref: { name: string; id: string }, data: Record<string, unknown>): void
      }) => Promise<T>): Promise<T> {
        return fn({
          async get(ref) {
            if (ref.name === "document_versions") return { exists: true, data: () => rows[ref.id] }
            if (ref.name === "documents") return { exists: true, data: () => ({ firmId: "firm-a", matterId: "m-priv", classification: "internal" }) }
            if (ref.name === "matters") return { exists: true, data: () => ({ firmId: "firm-a", classification: "privileged" }) }
            return { exists: false, data: () => undefined }
          },
          update(ref, data) {
            updates.push(ref.id)
            rows[ref.id] = { ...rows[ref.id], ...data }
          },
        })
      },
    }
    const result = await stampObservedRepairBatch(db as never, [
      { collection: "document_versions", id: "v-kept", classification: "privileged", documentId: "d-1" },
      { collection: "document_versions", id: "v-same", classification: "privileged", documentId: "d-1" },
      { collection: "document_versions", id: "v-open", classification: "privileged", documentId: "d-1" },
    ])
    expect(result).toEqual({ written: 1, skipped: 2 })
    expect(updates).toEqual(["v-open"])
    expect(rows["v-kept"]?.classification).toBe("internal")
    expect(rows["v-same"]?.classification).toBe("privileged")
    expect(rows["v-open"]?.classification).toBe("privileged")
  })

  it("splits a repair set into transactions of 200", async () => {
    let calls = 0
    const db = {
      collection(name: string) {
        return { doc(id: string) { return { name, id } } }
      },
      async runTransaction<T>(fn: (tx: {
        get(ref: { name: string; id: string }): Promise<{ exists: boolean; data(): unknown }>
        update(ref: { name: string; id: string }, data: Record<string, unknown>): void
      }) => Promise<T>): Promise<T> {
        calls += 1
        return fn({
          async get() {
            return { exists: true, data: () => ({ firmId: "firm-a", classification: "internal" }) }
          },
          update() {
            throw new Error("a stored label must not be written")
          },
        })
      },
    }
    const planned = Array.from({ length: REPAIR_TX_BATCH + 1 }, (_, index) => ({
      collection: "document_versions" as const,
      id: `v-${index}`,
      classification: "privileged" as const,
      documentId: "d-1",
    }))
    const result = await stampObservedRepairBatch(db as never, planned)
    expect(calls).toBe(2)
    expect(result.skipped).toBe(REPAIR_TX_BATCH + 1)
    expect(result.written).toBe(0)
  })
})

describe("commit binding", () => {
  it("refuses a dirty worktree and accepts a clean one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rlabel-git-"))
    execFileSync("git", ["init"], { cwd: dir })
    writeFileSync(path.join(dir, "note.txt"), "a\n")
    expect(() => assertCleanWorktree(dir)).toThrow(/dirty/)
    execFileSync("git", ["add", "note.txt"], { cwd: dir })
    execFileSync("git", ["commit", "-m", "note"], {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "label-test",
        GIT_AUTHOR_EMAIL: "label-test@example.com",
        GIT_COMMITTER_NAME: "label-test",
        GIT_COMMITTER_EMAIL: "label-test@example.com",
      },
    })
    expect(() => assertCleanWorktree(dir)).not.toThrow()
  })
})
