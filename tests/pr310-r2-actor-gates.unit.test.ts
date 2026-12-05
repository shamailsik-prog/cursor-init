// PR310 R2: role gate (L-006), terminal assign (E-004), membership (mutant c).
// Synthetic firm only. These assertions fail on 95dd52df.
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
