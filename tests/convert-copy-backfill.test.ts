/**
 * Convert backfill plans a matterId onto copies of a document that now names a matter.
 * The test never opens a Firebase project.
 */
import { describe, expect, it } from "vitest"
import {
  formatConvertCopyDryRun,
  planConvertCopyBackfill,
  type ConvertCopyInput,
} from "@/platform/persistence/convertCopyBackfill"
import { convertCopyPlanDigest } from "@/platform/persistence/convertCopyBackfill"
import { convertCopyExitCode, runConvertCopyBackfill } from "../scripts/lib/convertCopyBackfillCli"
import { assessConvertCopyMarker } from "../scripts/lib/convertCopyBackfillMarker"
import { currentMarkerBinding, currentMarkerContext } from "../scripts/lib/deployMarkerBinding"
import { stampConvertCopyBatch } from "../scripts/lib/convertCopyBackfillAdmin"

const row = (id: string, data: Record<string, unknown>) => ({ id, data })

function input(extra: Partial<ConvertCopyInput> = {}): ConvertCopyInput {
  return {
    documents: [row("d-bound", { firmId: "firm-a", matterId: "m-1" }), row("d-loose", { firmId: "firm-a", matterId: null })],
    ...extra,
  }
}

describe("planConvertCopyBackfill", () => {
  it("stamps a stale workflow and version from the document and leaves a loose document", () => {
    const plan = planConvertCopyBackfill(
      input({
        documentWorkflow: [
          row("d-bound", { firmId: "firm-a", documentId: "d-bound", matterId: null }),
          row("d-loose", { firmId: "firm-a", documentId: "d-loose", matterId: null }),
        ],
        documentVersions: [row("v-1", { firmId: "firm-a", documentId: "d-bound", matterId: null, classification: "internal" })],
        jobs: [row("j-set", { firmId: "firm-a", documentId: "d-bound", matterId: "m-1", classification: "internal" })],
      })
    )
    expect(plan.stamps).toEqual([
      expect.objectContaining({ collection: "document_workflow", id: "d-bound", matterId: "m-1" }),
      expect.objectContaining({ collection: "document_versions", id: "v-1", matterId: "m-1" }),
    ])
    expect(plan.left).toContain("document_workflow/d-loose")
    expect(plan.alreadySet).toContain("jobs/j-set")
    expect(formatConvertCopyDryRun(plan)).toContain("summary pending=2")
    const healed = planConvertCopyBackfill(
      input({
        documentWorkflow: [row("d-bound", { firmId: "firm-a", documentId: "d-bound", matterId: "m-1" })],
      })
    )
    expect(healed.stamps).toEqual([])
    expect(convertCopyExitCode(healed, 0, true)).toBe(0)
  })

  it("blocks a committee row whose documents name different matters and does not invent one", () => {
    const plan = planConvertCopyBackfill(
      input({
        documents: [
          row("d-a", { firmId: "firm-a", matterId: "m-1" }),
          row("d-b", { firmId: "firm-a", matterId: "m-2" }),
        ],
        committeeOutputs: [row("co-1", { firmId: "firm-a", matterId: null, documentIds: ["d-a", "d-b"], classification: "internal" })],
      })
    )
    expect(plan.stamps).toEqual([])
    expect(plan.blocked).toEqual(["committee_outputs/co-1"])
    expect(convertCopyExitCode(plan, 0, false)).toBe(1)
  })

  it("exits 1 on --expect-zero while a copy is still stale, and 0 after the stamp", async () => {
    const loaded = input({
      documentWorkflow: [row("d-bound", { firmId: "firm-a", documentId: "d-bound", matterId: null })],
    })
    const lines: string[] = []
    const deps = {
      load: async () => loaded,
      stampBatch: async () => ({ written: 0, blocked: 0 }),
      log: (line: string) => lines.push(line),
    }
    expect(await runConvertCopyBackfill([], deps)).toBe(0)
    expect(await runConvertCopyBackfill(["--expect-zero"], deps)).toBe(1)
    expect(lines.at(-1)).toContain("summary pending=1")
  })

  it("a resume cursor does not certify the copies it skipped", async () => {
    const loaded = input({
      documents: [
        row("d-a", { firmId: "firm-a", matterId: "m-1" }),
        row("d-b", { firmId: "firm-a", matterId: "m-1" }),
      ],
      documentWorkflow: [
        row("d-a", { firmId: "firm-a", documentId: "d-a", matterId: null }),
        row("d-b", { firmId: "firm-a", documentId: "d-b", matterId: null }),
      ],
    })
    const recorded: Array<{ pending: number; kind: string; mode: string; projectId: string }> = []
    const code = await runConvertCopyBackfill(
      ["--project", "sikander-legal-os-stg", "--resume-after", "document_workflow/d-a"],
      {
        load: async () => loaded,
        stampBatch: async () => ({ written: 0, blocked: 0 }),
        recordMarker: (marker) => recorded.push(marker),
      },
      { target: { mode: "project", projectId: "sikander-legal-os-stg", production: false } }
    )
    expect(code).toBe(0)
    expect(recorded[0]?.pending).toBe(2)
    expect(assessConvertCopyMarker(JSON.stringify(recorded[0]), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "pending",
    })
  })
})

describe("stampConvertCopyBatch", () => {
  it("writes the document matterId and leaves the row on the second call", async () => {
    const workflow = { id: "d-bound", exists: true, data: () => ({ firmId: "firm-a", documentId: "d-bound", matterId: null }) }
    const db = {
      collection(name: string) {
        return {
          doc(id: string) {
            return { name, id }
          },
        }
      },
      async runTransaction<T>(fn: (tx: {
        get(ref: { name: string; id: string }): Promise<{ exists: boolean; data(): unknown }>
        update(ref: { name: string; id: string }, data: Record<string, unknown>): void
      }) => Promise<T>): Promise<T> {
        return fn({
          async get(ref) {
            if (ref.name === "document_workflow") return { exists: true, data: () => workflow.data() }
            if (ref.name === "documents" && ref.id === "d-bound") {
              return { exists: true, data: () => ({ firmId: "firm-a", matterId: "m-1" }) }
            }
            return { exists: false, data: () => undefined }
          },
          update(_ref, data) {
            const prev = workflow.data()
            workflow.data = () => ({ ...prev, ...data })
          },
        })
      },
    }
    const planned = { collection: "document_workflow" as const, id: "d-bound", matterId: "m-1", documentIds: ["d-bound"] }
    expect(await stampConvertCopyBatch(db as never, [planned])).toEqual({ written: 1, blocked: 0 })
    expect(workflow.data().matterId).toBe("m-1")
    expect(await stampConvertCopyBatch(db as never, [planned])).toEqual({ written: 0, blocked: 0 })
  })
})

describe("assessConvertCopyMarker", () => {
  const digest = convertCopyPlanDigest({ stamps: [], alreadySet: [], left: [], blocked: [] })
  const clear = {
    kind: "convert-copy-verify" as const,
    mode: "project" as const,
    projectId: "sikander-legal-os-stg",
    pending: 0,
    written: 0,
    blocked: 0,
    left: 0,
    batches: 0,
    ...currentMarkerBinding(digest),
  }
  const live = { pending: 0, blocked: 0, left: 0, planDigest: digest }

  it("accepts a real-project re-dry-run only when pending, blocked, and left are all 0", () => {
    expect(
      assessConvertCopyMarker(JSON.stringify(clear), { ...currentMarkerContext(), projectId: clear.projectId, live }).ok
    ).toBe(true)
    expect(
      assessConvertCopyMarker(JSON.stringify({ ...clear, left: 1 }), {
        ...currentMarkerContext(),
        projectId: clear.projectId,
        live: { ...live, left: 1 },
      })
    ).toEqual({ ok: false, reason: "left" })
    expect(assessConvertCopyMarker(JSON.stringify(clear), "sikander-legal-os-stg")).toEqual({ ok: false, reason: "commit" })
    expect(
      assessConvertCopyMarker(JSON.stringify(clear), { ...currentMarkerContext(), projectId: clear.projectId })
    ).toEqual({ ok: false, reason: "live" })
    expect(assessConvertCopyMarker(JSON.stringify({ ...clear, pending: 1 }), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "pending",
    })
    expect(assessConvertCopyMarker(JSON.stringify({ ...clear, kind: "convert-copy-apply" }), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "kind",
    })
    expect(assessConvertCopyMarker(JSON.stringify({ ...clear, mode: "emulator" }), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "mode",
    })
    expect(
      assessConvertCopyMarker(JSON.stringify(clear), {
        ...currentMarkerContext(),
        projectId: clear.projectId,
        live: { ...live, left: 5 },
      })
    ).toEqual({ ok: false, reason: "left" })
  })

  it("exits 1 on --expect-zero when a copy is left, and that marker does not authorise", async () => {
    const loaded = input({
      documentWorkflow: [row("d-missing", { firmId: "firm-a", documentId: "d-missing", matterId: null })],
    })
    const recorded: Array<{ left: number; pending: number; kind: string }> = []
    const deps = {
      load: async () => loaded,
      stampBatch: async () => ({ written: 0, blocked: 0 }),
      recordMarker: (marker: { left: number; pending: number; kind: string }) => recorded.push(marker),
    }
    const options = { target: { mode: "project" as const, projectId: "sikander-legal-os-stg", production: false } }
    expect(await runConvertCopyBackfill(["--expect-zero"], deps, options)).toBe(1)
    expect(await runConvertCopyBackfill([], deps, options)).toBe(0)
    expect(recorded.at(-1)?.left).toBeGreaterThan(0)
    expect(assessConvertCopyMarker(JSON.stringify(recorded.at(-1)), "sikander-legal-os-stg")).toEqual({
      ok: false,
      reason: "left",
    })
  })

  it("records pending 0 after every planned copy is written", async () => {
    const loaded = input({
      documents: [
        row("d-a", { firmId: "firm-a", matterId: "m-1" }),
        row("d-b", { firmId: "firm-a", matterId: "m-1" }),
      ],
      documentWorkflow: [
        row("d-a", { firmId: "firm-a", documentId: "d-a", matterId: null }),
        row("d-b", { firmId: "firm-a", documentId: "d-b", matterId: null }),
      ],
    })
    const recorded: Array<{ pending: number }> = []
    await runConvertCopyBackfill(
      ["--apply"],
      {
        load: async () => loaded,
        stampBatch: async (stamps) => ({ written: stamps.length, blocked: 0 }),
        recordMarker: (marker) => recorded.push(marker),
      },
      { target: { mode: "project", projectId: "sikander-legal-os-stg", production: false } }
    )
    expect(recorded[0]?.pending).toBe(0)
  })

  it("an apply marker records the full pending count when a resume cursor skips rows", async () => {
    const loaded = input({
      documents: [
        row("d-a", { firmId: "firm-a", matterId: "m-1" }),
        row("d-b", { firmId: "firm-a", matterId: "m-1" }),
      ],
      documentWorkflow: [
        row("d-a", { firmId: "firm-a", documentId: "d-a", matterId: null }),
        row("d-b", { firmId: "firm-a", documentId: "d-b", matterId: null }),
      ],
    })
    const recorded: Array<{ pending: number; kind: string; left: number }> = []
    await runConvertCopyBackfill(
      ["--apply", "--resume-after", "document_workflow/d-b"],
      {
        load: async () => loaded,
        stampBatch: async () => ({ written: 0, blocked: 0 }),
        recordMarker: (marker) => recorded.push(marker),
      },
      { target: { mode: "project", projectId: "sikander-legal-os-stg", production: false } }
    )
    expect(recorded[0]?.kind).toBe("convert-copy-apply")
    expect(recorded[0]?.pending).toBe(2)
    expect(recorded[0]?.left).toBeGreaterThanOrEqual(0)
  })
})
