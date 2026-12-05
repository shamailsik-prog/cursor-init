// PR310 R2: role gate (L-006), terminal assign (E-004), membership (mutant c).
// Synthetic firm only. These assertions fail on 95dd52df.
import { spawnSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createMemoryRepositories } from "@/platform/persistence/spineRepositories"
import { newStore, type DocumentRecord, type Role } from "@/platform/spine/store"
import * as wf from "@/services/d1-7/documentWorkflow"

function setup(role: Role, member = true) {
  const store = newStore()
  store.users.set("u1", { id: "u1", firmId: "firmA", role, clearanceLevel: "confidential", name: "x" } as never)
  store.users.set("rv", { id: "rv", firmId: "firmA", role: "associate", clearanceLevel: "confidential", name: "r" } as never)
  store.matters.set("m1", { id: "m1", firmId: "firmA", classification: "internal" } as never)
  if (member) store.members.set(store.memberKey("m1", "u1"), { matterId: "m1", userId: "u1", firmId: "firmA" } as never)
  store.members.set(store.memberKey("m1", "rv"), { matterId: "m1", userId: "rv", firmId: "firmA" } as never)
  const doc = {
    id: "d1",
    firmId: "firmA",
    matterId: "m1",
    contentHash: "abc",
    sourceChannel: "web",
    classification: "internal",
    storagePath: "memory://d1",
    isImmutable: false,
    byteSize: 1,
    mimeType: "application/pdf",
    objectVersion: 1,
    uploadedBy: "u1",
    objectBytesStatus: "missing",
  } as unknown as DocumentRecord
  store.documents.set("d1", doc)
  return { store, repos: createMemoryRepositories(store) }
}

function terminal(store: ReturnType<typeof newStore>) {
  store.documentWorkflow.set("d1", {
    documentId: "d1",
    firmId: "firmA",
    matterId: "m1",
    status: "complete",
    reviewerId: "rv",
    updatedAt: 1,
    version: 3,
  })
}

describe("L-006 workflow actor role", () => {
  for (const role of ["intern", "client", "accounts"] as const) {
    it(`${role} cannot assign a reviewer`, async () => {
      const { store, repos } = setup(role)
      await expect(
        wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
      ).rejects.toThrow(/role not allowed/)
    })

    it(`${role} cannot submit a review decision`, async () => {
      const { store, repos } = setup(role)
      await expect(
        wf.reviewDocumentWorkflow(store, repos, {
          actorId: "u1",
          documentId: "d1",
          decision: "confirm_classification",
        })
      ).rejects.toThrow(/role not allowed/)
    })
  }

  it("intern transition stays refused", async () => {
    const { store, repos } = setup("intern")
    await expect(
      wf.transitionDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", nextStatus: "processing" })
    ).rejects.toThrow(/role not allowed/)
  })
})

describe("E-008 terminal self-transition", () => {
  it("refuses a terminal status moving to the same terminal status", async () => {
    const { store, repos } = setup("partner")
    terminal(store)
    await expect(
      wf.transitionDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", nextStatus: "complete" })
    ).rejects.toMatchObject({ status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get("d1")).toMatchObject({ status: "complete", version: 3 })
  })
})

describe("E-009 assign barrier stays out of a hosted process", () => {
  async function withEnv(env: Record<string, string | undefined>, run: () => Promise<void>) {
    const previous = new Map<string, string | undefined>()
    for (const key of Object.keys(env)) previous.set(key, process.env[key])
    try {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await run()
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }

  it("throws when the barrier is configured on a hosted process", async () => {
    const { store, repos } = setup("partner")
    await withEnv(
      {
        SIKANDER_WORKFLOW_ASSIGN_BARRIER: "1",
        NODE_ENV: "production",
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      },
      async () => {
        await expect(
          wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
        ).rejects.toThrow(/barrier refused/)
      }
    )
    expect(store.documentWorkflow.has("d1")).toBe(false)
  })

  it("throws when the barrier is configured without the emulator", async () => {
    const { store, repos } = setup("partner")
    await withEnv(
      {
        SIKANDER_WORKFLOW_ASSIGN_BARRIER: "1",
        NODE_ENV: "test",
        FIRESTORE_EMULATOR_HOST: undefined,
      },
      async () => {
        await expect(
          wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
        ).rejects.toThrow(/barrier refused/)
      }
    )
  })

  it("does not call a hook that was planted on a hosted process", async () => {
    const { store, repos } = setup("partner")
    const key = Symbol.for("sikander.workflowAssignBarrier")
    const host = globalThis as Record<symbol, unknown>
    let called = false
    host[key] = async () => {
      called = true
    }
    try {
      await withEnv(
        {
          SIKANDER_WORKFLOW_ASSIGN_BARRIER: "1",
          NODE_ENV: "production",
          FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        },
        async () => {
          await expect(
            wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
          ).rejects.toThrow(/barrier refused/)
        }
      )
      expect(called).toBe(false)
      expect(store.documentWorkflow.has("d1")).toBe(false)
    } finally {
      delete host[key]
    }
  })

  it("the register module throws in production and stays idle when the flag is unset", () => {
    const register = path.join(__dirname, "helpers/assignOverlapBarrier.cjs")
    const probe = spawnSync(
      process.execPath,
      [
        "-e",
        "require(process.argv[1]); console.log(typeof globalThis[Symbol.for('sikander.workflowAssignBarrier')])",
        register,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          SIKANDER_WORKFLOW_ASSIGN_BARRIER: "1",
          FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        },
      }
    )
    expect(probe.status).not.toBe(0)
    expect(`${probe.stderr}`).toMatch(/barrier refused/)

    const idle = spawnSync(
      process.execPath,
      [
        "-e",
        "require(process.argv[1]); console.log(typeof globalThis[Symbol.for('sikander.workflowAssignBarrier')])",
        register,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
        },
      }
    )
    expect(idle.status).toBe(0)
    expect(idle.stdout.trim()).toBe("undefined")
  })

  it("throws when a race barrier is configured on a hosted process", async () => {
    const { store, repos } = setup("partner")
    await withEnv(
      {
        SIKANDER_WORKFLOW_RACE_BARRIER: "1",
        SIKANDER_WORKFLOW_ASSIGN_BARRIER: undefined,
        NODE_ENV: "production",
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      },
      async () => {
        await expect(
          wf.transitionDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", nextStatus: "processing" })
        ).rejects.toThrow(/barrier refused/)
      }
    )
    expect(store.documentWorkflow.has("d1")).toBe(false)
  })

  it("does not arm the barrier when the flag is unset", async () => {
    const { store, repos } = setup("partner")
    await withEnv(
      {
        SIKANDER_WORKFLOW_ASSIGN_BARRIER: undefined,
        SIKANDER_WORKFLOW_RACE_BARRIER: undefined,
        NODE_ENV: "production",
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      },
      async () => {
        const row = await wf.assignDocumentWorkflow(store, repos, {
          actorId: "u1",
          documentId: "d1",
          reviewerId: "rv",
        })
        expect(row.reviewerId).toBe("rv")
      }
    )
  })
})

describe("E-004 terminal workflow row", () => {
  it("refuses assign once the row is terminal", async () => {
    const { store, repos } = setup("partner")
    terminal(store)
    await expect(
      wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
    ).rejects.toMatchObject({ status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get("d1")).toMatchObject({ status: "complete", version: 3, reviewerId: "rv" })
  })

  it("refuses a decision once the row is terminal", async () => {
    const { store, repos } = setup("partner")
    terminal(store)
    await expect(
      wf.reviewDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", decision: "confirm_classification" })
    ).rejects.toMatchObject({ status: 409, code: "workflow_conflict" })
    expect(store.documentWorkflow.get("d1")).toMatchObject({ status: "complete", version: 3 })
  })
})

describe("membership on transition, assign and decide", () => {
  it("refuses a non-member on transition", async () => {
    const { store, repos } = setup("associate", false)
    await expect(
      wf.transitionDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", nextStatus: "processing" })
    ).rejects.toThrow(/not permitted/)
    expect(store.documentWorkflow.has("d1")).toBe(false)
  })

  it("refuses a non-member on assign", async () => {
    const { store, repos } = setup("associate", false)
    await expect(
      wf.assignDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", reviewerId: "rv" })
    ).rejects.toThrow(/not permitted/)
    expect(store.documentWorkflow.has("d1")).toBe(false)
  })

  it("refuses a non-member on decide", async () => {
    const { store, repos } = setup("associate", false)
    await expect(
      wf.reviewDocumentWorkflow(store, repos, { actorId: "u1", documentId: "d1", decision: "confirm_classification" })
    ).rejects.toThrow(/not permitted/)
    expect(store.documentWorkflow.has("d1")).toBe(false)
  })
})
