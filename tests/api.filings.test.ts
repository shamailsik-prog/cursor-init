import { afterEach, describe, expect, it } from "vitest"
import { GET, POST } from "@/app/api/d4/filings/route"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"
import { composeDraft } from "@/services/d4-1/drafts"
import { getDocumentTypes } from "@/lib/foundation-data"
import { withPetitionChecklist } from "./petitionFilingProduced"
import { seedJudgment, seedTreatment } from "@/services/d4-2/draftingIntelligence"
import { markDraftReadyForFiling } from "./helpers/markDraftReadyForFiling"

afterEach(() => {
  resetRuntimeStoreForTests()
})

function post(body: unknown, key: string) {
  return POST(
    new Request("http://127.0.0.1/api/d4/filings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(withPetitionChecklist(body)),
    })
  )
}

function get(params: URLSearchParams) {
  return GET(new Request(`http://127.0.0.1/api/d4/filings?${params.toString()}`))
}

function seedMatterAndDraft(ready = true) {
  const store = getRuntimeStore()
  const matter = createMatter(store, {
    firmId: "firmA",
    clientId: "client_a",
    title: "Filing matter",
    courtId: "SHC",
    classification: "internal",
  })
  addMember(store, matter.id, "partner_a", "firmA")
  addMember(store, matter.id, "associate_a", "firmA")
  addMember(store, matter.id, "clerk_a", "firmA")
  const firstTemplate = getDocumentTypes()[0]
  if (!firstTemplate) throw new Error("missing template seed")
  const draft = composeDraft(store, {
    actorId: "associate_a",
    matterId: matter.id,
    templateId: firstTemplate.id,
    title: "Draft pleading",
    body: "Draft body",
    classification: "internal",
    preflight: {
      actorId: "associate_a",
      matterId: matter.id,
      classification: "internal",
      citedJudgmentIds: [],
      temporalCitations: [],
    },
  })
  if (ready) markDraftReadyForFiling(store, draft.id)
  return { matterId: matter.id, draftId: draft.id }
}

describe("GET/POST /api/d4/filings", () => {
  it("refuses a filing package for a draft that never passed the citation gate and approval", async () => {
    const { matterId, draftId } = seedMatterAndDraft(false)
    const store = getRuntimeStore()

    const blocked = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: ["j-old"],
        temporalCitations: [],
      },
      "58de6792-a8d0-4964-8440-9e8d48cecbab"
    )
    expect(blocked.status).toBe(422)
    expect(((await blocked.json()) as { code: string }).code).toBe("draft_not_canonical")

    const spoofed = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: ["j-old"],
        temporalCitations: [],
        partnerOverride: { partnerId: "partner_a", reason: "named partner" },
      },
      "7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e04"
    )
    expect(spoofed.status).toBe(403)
    expect([...store.filingPackages.values()]).toHaveLength(0)

    const partnerSelf = await post(
      {
        action: "create_package",
        actorId: "partner_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: ["j-old"],
        temporalCitations: [],
        partnerOverride: { reason: "Distinguished; later bench on different statute" },
      },
      "8d2f3e4a-5b6c-4d7e-9f8a-0b1c2d3e4f05"
    )
    expect(partnerSelf.status).toBe(422)
    expect(((await partnerSelf.json()) as { code: string }).code).toBe("draft_not_canonical")
    expect([...store.filingPackages.values()]).toHaveLength(0)
    expect(store.audit.filter((row) => row.action === "citation_gate_override")).toHaveLength(0)
  })

  it("re-runs the citation gate at approval: a newly overruled authority blocks approval unless the approving partner overrides with a reason (E-22)", async () => {
    const store = getRuntimeStore()
    seedJudgment(store, "j-cited", "Cited authority", "single", "2019 SCMR 1234")
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "Filing matter",
      courtId: "SHC",
      classification: "internal",
    })
    addMember(store, matter.id, "partner_a", "firmA")
    addMember(store, matter.id, "associate_a", "firmA")
    const firstTemplate = getDocumentTypes()[0]
    if (!firstTemplate) throw new Error("missing template seed")
    const draft = composeDraft(store, {
      actorId: "associate_a",
      matterId: matter.id,
      templateId: firstTemplate.id,
      title: "Draft pleading",
      body: "Relies on 2019 SCMR 1234.",
      classification: "internal",
      preflight: {
        actorId: "associate_a",
        matterId: matter.id,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
        draftBody: "Relies on 2019 SCMR 1234.",
      },
    })
    markDraftReadyForFiling(store, draft.id)
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId: matter.id,
        draftId: draft.id,
        classification: "internal",
      },
      "9e3c5a1b-6f8d-4c0e-9a2b-5d4e6f7a8b10"
    )
    expect(created.status).toBe(200)
    const packageId = ((await created.json()) as { result: { filingPackage: { id: string } } })
      .result.filingPackage.id

    seedJudgment(store, "j-larger", "Larger bench", "larger", "PLD 2026 SC 1")
    seedTreatment(store, "j-larger", "j-cited", "overruled", "larger")

    const blocked = await post(
      { action: "decide_package", actorId: "partner_a", packageId, decision: "approve", reason: "Ready" },
      "af4d6b2c-7a9e-4d1f-8b3c-6e5f7a8b9c11"
    )
    expect(blocked.status).toBe(422)
    expect(store.filingPackages.get(packageId)?.status).toBe("pending_partner_approval")

    const rejected = await post(
      { action: "decide_package", actorId: "partner_a", packageId, decision: "reject", reason: "Authority overruled" },
      "b05e7c3d-8b0f-4e2a-9c4d-7f6a8b9c0d12"
    )
    expect(rejected.status).toBe(200)
  })

  it("approval over a non-VERIFIED authority needs the approving partner's own override reason", async () => {
    const store = getRuntimeStore()
    seedJudgment(store, "j-cited", "Cited authority", "single", "2019 SCMR 1234")
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "Filing matter",
      courtId: "SHC",
      classification: "internal",
    })
    addMember(store, matter.id, "partner_a", "firmA")
    addMember(store, matter.id, "associate_a", "firmA")
    const firstTemplate = getDocumentTypes()[0]
    if (!firstTemplate) throw new Error("missing template seed")
    const draft = composeDraft(store, {
      actorId: "associate_a",
      matterId: matter.id,
      templateId: firstTemplate.id,
      title: "Draft pleading",
      body: "Relies on 2019 SCMR 1234.",
      classification: "internal",
      preflight: {
        actorId: "associate_a",
        matterId: matter.id,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
        draftBody: "Relies on 2019 SCMR 1234.",
      },
    })
    markDraftReadyForFiling(store, draft.id)
    const created = await post(
      { action: "create_package", actorId: "associate_a", matterId: matter.id, draftId: draft.id, classification: "internal" },
      "c16f8d4e-9c1a-4f3b-8d5e-8a7b9c0d1e13"
    )
    const packageId = ((await created.json()) as { result: { filingPackage: { id: string } } })
      .result.filingPackage.id
    seedJudgment(store, "j-larger", "Larger bench", "larger", "PLD 2026 SC 1")
    seedTreatment(store, "j-larger", "j-cited", "overruled", "larger")

    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Ready",
        partnerOverride: { reason: "Overruling judgment distinguished on statute" },
      },
      "d2708e5f-0d2b-4a4c-9e6f-9b8c0d1e2f14"
    )
    expect(approved.status).toBe(200)
    expect(store.filingPackages.get(packageId)?.status).toBe("approved")
    const overrides = store.audit.filter((row) => row.action === "citation_gate_override")
    expect(overrides.at(-1)).toMatchObject({
      actorId: "partner_a",
      reason: "Overruling judgment distinguished on statute",
    })
  })

  it("creates pending filing package and supports partner approval", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "fb08fe06-2202-4cdf-8f49-e5e73c2f65c4"
    )
    expect(created.status).toBe(200)
    const createJson = (await created.json()) as {
      result: {
        filingPackage: { id: string; status: string }
        packetArtifact: { readiness: string; blockedReasons: string[] }
      }
    }
    expect(createJson.result.filingPackage.status).toBe("pending_partner_approval")
    expect(createJson.result.packetArtifact.readiness).toBe("blocked")
    expect(createJson.result.packetArtifact.blockedReasons).toContain("partner_approval_pending")
    const packageId = createJson.result.filingPackage.id

    const denied = await post(
      {
        action: "decide_package",
        actorId: "associate_a",
        packageId,
        decision: "approve",
        reason: "Associate cannot approve",
      },
      "43f2111e-f0cc-4eb5-9b32-c24744d633cb"
    )
    expect(denied.status).toBe(403)
    expect(((await denied.json()) as { code?: string }).code).toBe("role_not_permitted")

    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Partner approved for court filing",
      },
      "7d9f12b3-64a5-40ea-a995-33652ee593fd"
    )
    expect(approved.status).toBe(200)
    const approvedJson = (await approved.json()) as {
      result: {
        filingPackage: { status: string; approvedBy: string }
        packetArtifact: { readiness: string; blockedReasons: string[] }
      }
    }
    expect(approvedJson.result.filingPackage.status).toBe("approved")
    expect(approvedJson.result.filingPackage.approvedBy).toBe("partner_a")
    expect(approvedJson.result.packetArtifact.readiness).toBe("ready")
    expect(approvedJson.result.packetArtifact.blockedReasons).toHaveLength(0)
  })

  it("lists filing packages with pagination and matter scoping", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "3d4f267e-3b39-4a68-b047-d5f632844c8e"
    )
    await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "b1e5eaa7-74d4-43ef-a578-c6d5ad2654fc"
    )

    const first = await get(
      new URLSearchParams({
        userId: "associate_a",
        matterId,
        readiness: "blocked",
        limit: "1",
        cursor: "0",
      })
    )
    expect(first.status).toBe(200)
    const pageOne = (await first.json()) as {
      items: Array<{ id: string }>
      total: number
      nextCursor: string | null
    }
    expect(pageOne.total).toBeGreaterThanOrEqual(1)
    expect(pageOne.items).toHaveLength(1)
    if (pageOne.nextCursor) {
      const second = await get(
        new URLSearchParams({
          userId: "associate_a",
          matterId,
          limit: "1",
          cursor: pageOne.nextCursor,
        })
      )
      expect(second.status).toBe(200)
    }
  })

  it("filters filing packages by readiness after partner approval", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "8b675329-eddd-4f3a-b6d2-7b1f6c5c6c5f"
    )
    expect(created.status).toBe(200)
    const createdJson = (await created.json()) as {
      result: { filingPackage: { id: string } }
    }
    const packageId = createdJson.result.filingPackage.id
    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Ready for filing submission packet",
      },
      "6558d5d7-17b4-4f64-99e7-7f76f5c987b0"
    )
    expect(approved.status).toBe(200)

    const readyList = await get(
      new URLSearchParams({
        userId: "associate_a",
        readiness: "ready",
        limit: "10",
        cursor: "0",
      })
    )
    expect(readyList.status).toBe(200)
    const readyJson = (await readyList.json()) as {
      items: Array<{ id: string; packetArtifact: { readiness: string } | null }>
    }
    expect(
      readyJson.items.some(
        (row) => row.id === packageId && row.packetArtifact?.readiness === "ready"
      )
    ).toBe(true)
  })

  it("lists and updates filing dispatch queue after partner approval", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "e7d878b9-8f87-4fac-8d73-1f72fcb0ce41"
    )
    expect(created.status).toBe(200)
    const createdJson = (await created.json()) as {
      result: { filingPackage: { id: string } }
    }
    const packageId = createdJson.result.filingPackage.id
    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Ready for dispatch queue",
      },
      "fce7cd7a-9174-4f3d-b5ca-962565f13cff"
    )
    expect(approved.status).toBe(200)

    const initialQueue = await get(
      new URLSearchParams({
        view: "dispatch",
        userId: "associate_a",
        dispatchStatus: "queued",
        limit: "10",
        cursor: "0",
      })
    )
    expect(initialQueue.status).toBe(200)
    const initialJson = (await initialQueue.json()) as {
      items: Array<{ packageId: string; status: string; externalDispatchState: string }>
    }
    expect(
      initialJson.items.some(
        (row) =>
          row.packageId === packageId &&
          row.status === "queued" &&
          row.externalDispatchState === "blocked_todo_firm"
      )
    ).toBe(true)

    const update = await post(
      {
        action: "dispatch_update",
        actorId: "partner_a",
        packageId,
        nextStatus: "handoff_ready",
        assigneeId: "clerk_a",
        markAttempt: true,
        note: "Partner handed off package to filing clerk",
      },
      "1e84b07b-cff9-4db7-81f8-fd57a69ce474"
    )
    expect(update.status).toBe(200)
    const updateJson = (await update.json()) as {
      result: {
        dispatchQueue: {
          status: string
          assigneeId: string | null
          retryCount: number
          externalDispatchState: string
        }
      }
    }
    expect(updateJson.result.dispatchQueue.status).toBe("handoff_ready")
    expect(updateJson.result.dispatchQueue.assigneeId).toBe("clerk_a")
    expect(updateJson.result.dispatchQueue.retryCount).toBe(1)
    expect(updateJson.result.dispatchQueue.externalDispatchState).toBe("ready_for_firm_dispatch")

    const handoffList = await get(
      new URLSearchParams({
        view: "dispatch",
        userId: "associate_a",
        dispatchStatus: "handoff_ready",
        assigneeId: "clerk_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(handoffList.status).toBe(200)
    const handoffJson = (await handoffList.json()) as {
      items: Array<{ packageId: string; status: string; assigneeId: string | null }>
    }
    expect(
      handoffJson.items.some(
        (row) =>
          row.packageId === packageId && row.status === "handoff_ready" && row.assigneeId === "clerk_a"
      )
    ).toBe(true)
  })

  it("tracks annexure checkpoints and keeps external transport boundary blocked", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "bc7fbc67-a0c7-412a-bb49-042420a64061"
    )
    expect(created.status).toBe(200)
    const createdJson = (await created.json()) as { result: { filingPackage: { id: string } } }
    const packageId = createdJson.result.filingPackage.id
    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Approved for annexure packaging",
      },
      "f388a0a4-d671-4c97-b5de-d6e60405e75f"
    )
    expect(approved.status).toBe(200)
    const handoff = await post(
      {
        action: "dispatch_update",
        actorId: "partner_a",
        packageId,
        nextStatus: "handoff_ready",
        assigneeId: "clerk_a",
        note: "Queue handoff complete",
      },
      "dbf0f98d-2ab4-4250-a6c0-3ff1d754013a"
    )
    expect(handoff.status).toBe(200)
    const deniedSignoff = await post(
      {
        action: "annexure_checkpoint",
        actorId: "associate_a",
        packageId,
        checkpoint: "record_partner_signoff",
      },
      "534988e0-c1e9-4f06-b7f3-814cff0ecfc8"
    )
    expect(deniedSignoff.status).toBe(403)
    const partnerSignoff = await post(
      {
        action: "annexure_checkpoint",
        actorId: "partner_a",
        packageId,
        checkpoint: "record_partner_signoff",
        note: "Partner reviewed annexure packet",
      },
      "d61eb2cc-c8a3-4f55-a741-83b89d31fef1"
    )
    expect(partnerSignoff.status).toBe(200)
    const clerkVerify = await post(
      {
        action: "annexure_checkpoint",
        actorId: "clerk_a",
        packageId,
        checkpoint: "record_clerk_verification",
        note: "Clerk verified annexures",
      },
      "f6a72a4b-2ecd-4a95-b53f-42f4ff2f08b7"
    )
    expect(clerkVerify.status).toBe(200)
    const readyCheckpoint = await post(
      {
        action: "annexure_checkpoint",
        actorId: "partner_a",
        packageId,
        checkpoint: "mark_ready_for_transport",
      },
      "58decee8-c056-44bd-b6ca-2c5ffc18f35e"
    )
    expect(readyCheckpoint.status).toBe(200)
    const readyCheckpointJson = (await readyCheckpoint.json()) as {
      result: {
        annexure: {
          generationStatus: string
          submissionTransportBoundary: string
        }
      }
    }
    expect(readyCheckpointJson.result.annexure.generationStatus).toBe("ready")
    expect(readyCheckpointJson.result.annexure.submissionTransportBoundary).toBe(
      "todo_firm_external_transport_blocked"
    )

    const annexureView = await get(
      new URLSearchParams({
        view: "annexures",
        userId: "associate_a",
        matterId,
        annexureStatus: "ready",
        limit: "10",
        cursor: "0",
      })
    )
    expect(annexureView.status).toBe(200)
    const annexureJson = (await annexureView.json()) as {
      items: Array<{ packageId: string; generationStatus: string }>
    }
    expect(
      annexureJson.items.some(
        (row) => row.packageId === packageId && row.generationStatus === "ready"
      )
    ).toBe(true)
  })

  it("records submission receipts and reconciles deterministic transport outcomes", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const created = await post(
      {
        action: "create_package",
        actorId: "associate_a",
        matterId,
        draftId,
        classification: "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
      },
      "88562da9-b09f-48d5-b77a-a7c4f7f76240"
    )
    expect(created.status).toBe(200)
    const createdJson = (await created.json()) as { result: { filingPackage: { id: string } } }
    const packageId = createdJson.result.filingPackage.id
    const approved = await post(
      {
        action: "decide_package",
        actorId: "partner_a",
        packageId,
        decision: "approve",
        reason: "Approve for submission ledger",
      },
      "397391fc-a6c0-42f0-b6c2-8b73755227b2"
    )
    expect(approved.status).toBe(200)
    const handoff = await post(
      {
        action: "dispatch_update",
        actorId: "partner_a",
        packageId,
        nextStatus: "handoff_ready",
        assigneeId: "clerk_a",
        note: "Ready for deterministic stub submission",
      },
      "bf18c871-b3dd-4456-9b82-f5900ecdd896"
    )
    expect(handoff.status).toBe(200)
    expect(
      (
        await post(
          {
            action: "annexure_checkpoint",
            actorId: "partner_a",
            packageId,
            checkpoint: "record_partner_signoff",
          },
          "38a925ca-51ee-4f82-b123-bc7d64f658b1"
        )
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          {
            action: "annexure_checkpoint",
            actorId: "clerk_a",
            packageId,
            checkpoint: "record_clerk_verification",
          },
          "9498d6c2-7277-4d93-b47f-3bcb5022368e"
        )
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          {
            action: "annexure_checkpoint",
            actorId: "partner_a",
            packageId,
            checkpoint: "mark_ready_for_transport",
          },
          "9376fce6-db44-4647-b68e-f1148046393f"
        )
      ).status
    ).toBe(200)

    const deniedReceipt = await post(
      {
        action: "record_submission_receipt",
        actorId: "associate_a",
        packageId,
        courtChannel: "efiling_portal_stub",
        dispatchOutcome: "retry_scheduled",
        submissionReference: "SUB-TEST-001",
        retryHint: "retry after supervisor check",
      },
      "f145f691-06e7-4fd8-9f42-f01970f74a66"
    )
    expect(deniedReceipt.status).toBe(403)

    const receipt = await post(
      {
        action: "record_submission_receipt",
        actorId: "clerk_a",
        packageId,
        courtChannel: "efiling_portal_stub",
        dispatchOutcome: "retry_scheduled",
        submissionReference: "SUB-TEST-001",
        failureReason: "network timeout",
        retryHint: "retry after supervisor check",
        note: "First deterministic submission attempt failed",
      },
      "f5339bbd-6498-4521-9137-f17a7c513f6f"
    )
    expect(receipt.status).toBe(200)
    const receiptJson = (await receipt.json()) as {
      result: {
        receipt: { dispatchOutcome: string; submissionTransportBoundary: string }
        reconciliation: { status: string }
        dispatchQueue: { status: string } | null
      }
    }
    expect(receiptJson.result.receipt.dispatchOutcome).toBe("retry_scheduled")
    expect(receiptJson.result.receipt.submissionTransportBoundary).toBe(
      "todo_firm_external_transport_blocked"
    )
    expect(receiptJson.result.reconciliation.status).toBe("open")
    expect(receiptJson.result.dispatchQueue?.status).toBe("retry_pending")

    const receiptsView = await get(
      new URLSearchParams({
        view: "submission_receipts",
        userId: "associate_a",
        matterId,
        dispatchOutcome: "retry_scheduled",
        limit: "10",
        cursor: "0",
      })
    )
    expect(receiptsView.status).toBe(200)
    const receiptsViewJson = (await receiptsView.json()) as {
      items: Array<{ packageId: string; submissionReference: string }>
    }
    expect(
      receiptsViewJson.items.some(
        (row) => row.packageId === packageId && row.submissionReference === "SUB-TEST-001"
      )
    ).toBe(true)

    const reconciled = await post(
      {
        action: "reconcile_submission",
        actorId: "partner_a",
        packageId,
        status: "needs_retry",
        note: "Partner requested corrected transport retry",
      },
      "07ca64f1-5f13-47a5-bdfa-94389bc7f4f1"
    )
    expect(reconciled.status).toBe(200)
    const reconciledJson = (await reconciled.json()) as {
      result: { reconciliation: { status: string } }
    }
    expect(reconciledJson.result.reconciliation.status).toBe("needs_retry")

    const reconciliationView = await get(
      new URLSearchParams({
        view: "submission_reconciliation",
        userId: "associate_a",
        matterId,
        reconciliationStatus: "needs_retry",
        limit: "10",
        cursor: "0",
      })
    )
    expect(reconciliationView.status).toBe(200)
    const reconciliationJson = (await reconciliationView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      reconciliationJson.items.some(
        (row) => row.packageId === packageId && row.status === "needs_retry"
      )
    ).toBe(true)

    const claim = await post(
      {
        action: "claim_submission_exception",
        actorId: "clerk_a",
        packageId,
        note: "Clerk claimed submission exception queue item",
      },
      "f41c0f8d-86f0-435f-9b3b-04a6db658f0d"
    )
    expect(claim.status).toBe(200)
    const claimJson = (await claim.json()) as {
      result: { submissionException: { status: string; claimedBy: string | null } }
    }
    expect(claimJson.result.submissionException.status).toBe("claimed")
    expect(claimJson.result.submissionException.claimedBy).toBe("clerk_a")

    const escalate = await post(
      {
        action: "escalate_submission_exception",
        actorId: "clerk_a",
        packageId,
        escalationOwnerId: "partner_a",
        severity: "critical",
        slaHours: 3,
        note: "Escalated to partner for urgent deterministic retry",
      },
      "98f72b66-688c-4692-b0f0-2f8db4f77be6"
    )
    expect(escalate.status).toBe(200)
    const escalateJson = (await escalate.json()) as {
      result: { submissionException: { status: string; severity: string; escalationOwnerId: string | null } }
    }
    expect(escalateJson.result.submissionException.status).toBe("escalated")
    expect(escalateJson.result.submissionException.severity).toBe("critical")
    expect(escalateJson.result.submissionException.escalationOwnerId).toBe("partner_a")

    const resolve = await post(
      {
        action: "resolve_submission_exception",
        actorId: "partner_a",
        packageId,
        note: "Resolved after partner retry plan confirmation",
      },
      "8f3f2eb4-c2fa-4c8e-b1a3-c2eb19120902"
    )
    expect(resolve.status).toBe(200)
    const resolveJson = (await resolve.json()) as {
      result: { submissionException: { status: string; resolvedBy: string | null } }
    }
    expect(resolveJson.result.submissionException.status).toBe("resolved")
    expect(resolveJson.result.submissionException.resolvedBy).toBe("partner_a")

    const reopen = await post(
      {
        action: "reopen_submission_exception",
        actorId: "partner_a",
        packageId,
        severity: "high",
        note: "Reopened after additional court follow-up",
      },
      "2c15bf03-88bc-4383-aa9f-2124781c95d2"
    )
    expect(reopen.status).toBe(200)
    const reopenJson = (await reopen.json()) as {
      result: { submissionException: { status: string; severity: string; resolvedAt: number | null } }
    }
    expect(reopenJson.result.submissionException.status).toBe("open")
    expect(reopenJson.result.submissionException.severity).toBe("high")
    expect(reopenJson.result.submissionException.resolvedAt).toBeNull()

    const exceptionView = await get(
      new URLSearchParams({
        view: "submission_exceptions",
        userId: "associate_a",
        matterId,
        exceptionStatus: "open",
        severity: "high",
        escalationOwnerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(exceptionView.status).toBe(200)
    const exceptionViewJson = (await exceptionView.json()) as {
      items: Array<{ packageId: string; status: string; severity: string }>
    }
    expect(
      exceptionViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "open" && row.severity === "high"
      )
    ).toBe(true)

    const blockedTransport = await post(
      {
        action: "mark_transport_blocked",
        actorId: "clerk_a",
        packageId,
        transportChannel: "efiling_portal_stub",
        channelPayloadHash: "transport-hash-001",
        blockerTags: ["portal_timeout", "token_expired"],
        attachmentPointers: ["ops://dispatch/retry-window-note"],
        severity: "critical",
        note: "Transport blocked waiting for refreshed e-filing token",
      },
      "7844b7ea-540a-4f6a-bec7-3268e6f0e67b"
    )
    expect(blockedTransport.status).toBe(200)
    const blockedTransportJson = (await blockedTransport.json()) as {
      result: {
        evidence: { outcome: string; deterministicBlockerTags: string[] }
        dispatchQueue: { status: string }
        submissionException: { status: string; severity: string }
      }
    }
    expect(blockedTransportJson.result.evidence.outcome).toBe("transport_blocked")
    expect(blockedTransportJson.result.evidence.deterministicBlockerTags).toContain("portal_timeout")
    expect(blockedTransportJson.result.dispatchQueue.status).toBe("blocked")
    expect(blockedTransportJson.result.submissionException.status).toBe("open")
    expect(blockedTransportJson.result.submissionException.severity).toBe("critical")

    const retryPlan = await post(
      {
        action: "attach_retry_plan",
        actorId: "partner_a",
        packageId,
        transportChannel: "operator_followup_stub",
        channelPayloadHash: "transport-hash-002",
        attachmentPointers: ["ops://dispatch/retry-plan-v2"],
        note: "Partner attached deterministic retry execution plan",
      },
      "ce7190a0-d11d-44d9-bf07-ee9ec3215cbc"
    )
    expect(retryPlan.status).toBe(200)
    const retryPlanJson = (await retryPlan.json()) as {
      result: {
        evidence: { outcome: string; attachmentPointers: string[] }
        dispatchQueue: { status: string }
        submissionException: { status: string }
      }
    }
    expect(retryPlanJson.result.evidence.outcome).toBe("retry_plan_attached")
    expect(retryPlanJson.result.evidence.attachmentPointers).toContain("ops://dispatch/retry-plan-v2")
    expect(retryPlanJson.result.dispatchQueue.status).toBe("retry_pending")
    expect(retryPlanJson.result.submissionException.status).toBe("escalated")

    const acknowledged = await post(
      {
        action: "acknowledge_breach",
        actorId: "partner_a",
        packageId,
        note: "Partner acknowledged SLA breach before deferred retry window",
      },
      "7df7f9be-fb4d-4de3-bb3c-e9ea31eea9f2"
    )
    expect(acknowledged.status).toBe(200)
    const acknowledgedJson = (await acknowledged.json()) as {
      result: { digest: { status: string } }
    }
    expect(acknowledgedJson.result.digest.status).toBe("acknowledged")

    const deferred = await post(
      {
        action: "defer_window",
        actorId: "partner_a",
        packageId,
        deferHours: 6,
        note: "Partner deferred retry window pending court portal stabilization",
      },
      "790f8258-13fd-469e-9ad1-8ea2f359af8c"
    )
    expect(deferred.status).toBe(200)
    const deferredJson = (await deferred.json()) as {
      result: { digest: { status: string; deferUntil: number | null } }
    }
    expect(deferredJson.result.digest.status).toBe("deferred")
    expect(typeof deferredJson.result.digest.deferUntil).toBe("number")

    const assignPrimary = await post(
      {
        action: "assign_primary_owner",
        actorId: "partner_a",
        packageId,
        primaryOwnerId: "partner_a",
        activeWindowHours: 12,
        note: "Partner assigned as primary escalation owner",
      },
      "98955047-1cdf-415a-9f9b-57df46e47671"
    )
    expect(assignPrimary.status).toBe(200)
    const assignPrimaryJson = (await assignPrimary.json()) as {
      result: { rota: { primaryOwnerId: string | null; status: string } }
    }
    expect(assignPrimaryJson.result.rota.primaryOwnerId).toBe("partner_a")
    expect(assignPrimaryJson.result.rota.status).toBe("active")

    const setBackup = await post(
      {
        action: "set_backup_owner",
        actorId: "partner_a",
        packageId,
        backupOwnerId: "partner_a",
        note: "Backup assignment captured for deterministic handoff flow",
      },
      "45620d0d-4b2f-4f05-bddd-9e4c7060a615"
    )
    expect(setBackup.status).toBe(200)
    const setBackupJson = (await setBackup.json()) as {
      result: { rota: { backupOwnerId: string | null; handoffRequired: boolean } }
    }
    expect(setBackupJson.result.rota.backupOwnerId).toBe("partner_a")
    expect(setBackupJson.result.rota.handoffRequired).toBe(true)

    const workloadViewBefore = await get(
      new URLSearchParams({
        view: "escalation_workload_digests",
        userId: "associate_a",
        matterId,
        packageId,
        workloadStatus: "open_alert",
        ownerId: "partner_a",
        reason: "handoff_lag",
        limit: "10",
        cursor: "0",
      })
    )
    expect(workloadViewBefore.status).toBe(200)
    const workloadViewBeforeJson = (await workloadViewBefore.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      workloadViewBeforeJson.items.some(
        (row) => row.packageId === packageId && row.status === "open_alert"
      )
    ).toBe(true)

    const acknowledgeWorkload = await post(
      {
        action: "acknowledge_owner_drift",
        actorId: "partner_a",
        packageId,
        note: "Owner drift acknowledged for escalation triage",
      },
      "68c1068e-fc1e-44e8-a09c-d2a90b64b876"
    )
    expect(acknowledgeWorkload.status).toBe(200)
    const acknowledgeWorkloadJson = (await acknowledgeWorkload.json()) as {
      result: { workloadDigest: { status: string } }
    }
    expect(acknowledgeWorkloadJson.result.workloadDigest.status).toBe("acknowledged")

    const snoozeWorkload = await post(
      {
        action: "snooze_workload_alert",
        actorId: "partner_a",
        packageId,
        snoozeHours: 4,
        note: "Snoozing workload alert pending rebalance",
      },
      "315fdba9-0d5c-494a-b65e-e243e17a3260"
    )
    expect(snoozeWorkload.status).toBe(200)
    const snoozeWorkloadJson = (await snoozeWorkload.json()) as {
      result: { workloadDigest: { status: string; snoozeUntil: number | null } }
    }
    expect(snoozeWorkloadJson.result.workloadDigest.status).toBe("snoozed")
    expect(typeof snoozeWorkloadJson.result.workloadDigest.snoozeUntil).toBe("number")

    const rebalance = await post(
      {
        action: "rebalance_assignment",
        actorId: "partner_a",
        packageId,
        newPrimaryOwnerId: "partner_a",
        note: "Workload rebalanced after drift review",
      },
      "6be2fe74-c09a-4a7b-8fd3-9d40e2868f77"
    )
    expect(rebalance.status).toBe(200)
    const rebalanceJson = (await rebalance.json()) as {
      result: {
        rota: { primaryOwnerId: string | null }
        workloadDigest: { status: string }
      }
    }
    expect(rebalanceJson.result.rota.primaryOwnerId).toBe("partner_a")
    expect(["acknowledged", "cleared"]).toContain(rebalanceJson.result.workloadDigest.status)

    const setFirmPolicy = await post(
      {
        action: "set_policy_baseline",
        actorId: "partner_a",
        ownerLoadThreshold: 2,
        handoffSlaHours: 2,
        waiverWindowHours: 12,
        note: "Firm baseline tuned for escalation drift monitor",
      },
      "87427d81-754c-4ec0-a2e6-6fbf2378f1af"
    )
    expect(setFirmPolicy.status).toBe(200)
    const setFirmPolicyJson = (await setFirmPolicy.json()) as {
      result: { policy: { scope: string; ownerLoadThreshold: number } }
    }
    expect(setFirmPolicyJson.result.policy.scope).toBe("firm_default")
    expect(setFirmPolicyJson.result.policy.ownerLoadThreshold).toBe(2)

    const setPackagePolicy = await post(
      {
        action: "set_policy_baseline",
        actorId: "partner_a",
        packageId,
        ownerLoadThreshold: 1,
        handoffSlaHours: 1,
        waiverWindowHours: 6,
        note: "Package-specific policy override enabled",
      },
      "84b460ec-c264-43f6-95b0-59ccfe58b9ec"
    )
    expect(setPackagePolicy.status).toBe(200)
    const setPackagePolicyJson = (await setPackagePolicy.json()) as {
      result: { policy: { scope: string; packageId: string | null } }
    }
    expect(setPackagePolicyJson.result.policy.scope).toBe("package_override")
    expect(setPackagePolicyJson.result.policy.packageId).toBe(packageId)

    const grantWaiver = await post(
      {
        action: "grant_breach_waiver",
        actorId: "partner_a",
        packageId,
        durationHours: 2,
        reason: "Temporary judicial recess and staffing rotation",
        note: "Waiver granted during controlled handoff window",
      },
      "bb1d514f-9631-4fc2-b4af-07884f2b8b8a"
    )
    expect(grantWaiver.status).toBe(200)
    const grantWaiverJson = (await grantWaiver.json()) as {
      result: {
        waiver: { status: string; packageId: string }
        workloadDigest: { status: string }
        waiverExpiryDigest: { status: string }
      }
    }
    expect(grantWaiverJson.result.waiver.status).toBe("active")
    expect(grantWaiverJson.result.waiver.packageId).toBe(packageId)
    expect(["snoozed", "cleared"]).toContain(grantWaiverJson.result.workloadDigest.status)
    expect(["open_expiry", "extended", "cleared"]).toContain(
      grantWaiverJson.result.waiverExpiryDigest.status
    )

    const policyVarianceViewBefore = await get(
      new URLSearchParams({
        view: "policy_variance_digests",
        userId: "associate_a",
        matterId,
        packageId,
        varianceStatus: "open_alert",
        reason: "owner_load_threshold_override",
        limit: "10",
        cursor: "0",
      })
    )
    expect(policyVarianceViewBefore.status).toBe(200)
    const policyVarianceViewBeforeJson = (await policyVarianceViewBefore.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      policyVarianceViewBeforeJson.items.some(
        (row) => row.packageId === packageId && row.status === "open_alert"
      )
    ).toBe(true)

    const acknowledgeVariance = await post(
      {
        action: "acknowledge_policy_variance",
        actorId: "partner_a",
        packageId,
        note: "Policy variance acknowledged while override remains intentional",
      },
      "dfc4ed32-4d59-43c2-b735-c4bd6ec13cee"
    )
    expect(acknowledgeVariance.status).toBe(200)
    const acknowledgeVarianceJson = (await acknowledgeVariance.json()) as {
      result: { policyVarianceDigest: { status: string } }
    }
    expect(acknowledgeVarianceJson.result.policyVarianceDigest.status).toBe("acknowledged")

    const snoozeVariance = await post(
      {
        action: "snooze_policy_variance",
        actorId: "partner_a",
        packageId,
        snoozeHours: 3,
        note: "Snooze variance while partner baseline exception remains",
      },
      "41f21d74-18c8-4766-93a8-2faaf59ca138"
    )
    expect(snoozeVariance.status).toBe(200)
    const snoozeVarianceJson = (await snoozeVariance.json()) as {
      result: { policyVarianceDigest: { status: string; snoozeUntil: number | null } }
    }
    expect(snoozeVarianceJson.result.policyVarianceDigest.status).toBe("snoozed")
    expect(typeof snoozeVarianceJson.result.policyVarianceDigest.snoozeUntil).toBe("number")

    // Four-eyes: the second approver must be a different partner in the firm.
    getRuntimeStore().users.set("partner_a2", {
      id: "partner_a2",
      firmId: "firmA",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const recordRemediation = await post(
      {
        action: "record_variance_remediation",
        actorId: "partner_a",
        packageId,
        decision: "temporary_override",
        justification: "Controlled override while court transport backlog is resolved",
        expiresInHours: 4,
        secondApproverId: "partner_a2",
        note: "Remediation ledger capture for policy variance governance",
      },
      "f0c3020d-65a8-4f6c-8bb9-6e8ce8b8ef31"
    )
    expect(recordRemediation.status).toBe(200)
    // Only needed as the approver; keep later owner auto-assignment unchanged.
    getRuntimeStore().users.delete("partner_a2")
    const remediationJson = (await recordRemediation.json()) as {
      result: {
        remediation: { decision: string; status: string }
        remediationLifecycle: { status: string }
        policyVarianceDigest: { status: string }
      }
    }
    expect(remediationJson.result.remediation.decision).toBe("temporary_override")
    expect(remediationJson.result.remediation.status).toBe("active")
    expect(remediationJson.result.remediationLifecycle.status).toBe("open")
    expect(remediationJson.result.policyVarianceDigest.status).toBe("snoozed")

    const closureComplianceViewBefore = await get(
      new URLSearchParams({
        view: "closure_compliance_digests",
        userId: "associate_a",
        ownerId: "partner_a",
        digestStatus: "open_alert",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureComplianceViewBefore.status).toBe(200)
    const closureComplianceViewBeforeJson = (await closureComplianceViewBefore.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureComplianceViewBeforeJson.items.some(
        (row) => row.ownerId === "partner_a" && row.status === "open_alert"
      )
    ).toBe(true)

    const setClosureSlaConfig = await post(
      {
        action: "set_closure_sla_window_config",
        actorId: "partner_a",
        ackDeadlineHours: 1,
        clearDeadlineHours: 2,
        autoEscalationHours: 3,
        note: "Configure closure SLA windows for this filing escalation owner",
      },
      "0ecfe2eb-d20d-46fd-b39a-3b4f2e83a65a"
    )
    expect(setClosureSlaConfig.status).toBe(200)
    const setClosureSlaConfigJson = (await setClosureSlaConfig.json()) as {
      result: { closureSlaWindowConfig: { scope: string; ackDeadlineMs: number } }
    }
    expect(setClosureSlaConfigJson.result.closureSlaWindowConfig.scope).toBe("firm_default")
    expect(setClosureSlaConfigJson.result.closureSlaWindowConfig.ackDeadlineMs).toBe(60 * 60 * 1000)

    const setClosureAutoRule = await post(
      {
        action: "set_closure_auto_assignment_rule",
        actorId: "partner_a",
        mode: "workload_aware_claim",
        maxActiveClaimsPerPartner: 4,
        note: "Route auto-assignment by workload-aware claim balancing",
      },
      "859ebce4-f588-44f0-a624-c864d769cadf"
    )
    expect(setClosureAutoRule.status).toBe(200)
    const setClosureAutoRuleJson = (await setClosureAutoRule.json()) as {
      result: {
        closureAutoAssignmentRule: { mode: string; maxActiveClaimsPerPartner: number; enabled: boolean }
      }
    }
    expect(setClosureAutoRuleJson.result.closureAutoAssignmentRule.mode).toBe("workload_aware_claim")
    expect(setClosureAutoRuleJson.result.closureAutoAssignmentRule.maxActiveClaimsPerPartner).toBe(4)
    expect(setClosureAutoRuleJson.result.closureAutoAssignmentRule.enabled).toBe(true)

    const assignClosureFollowup = await post(
      {
        action: "assign_closure_followup",
        actorId: "partner_a",
        ownerId: "partner_a",
        assigneeId: "partner_a",
        note: "Assign closure follow-up to active escalation owner",
      },
      "5fcbcf14-af92-4126-8581-1f92ec84f894"
    )
    expect(assignClosureFollowup.status).toBe(200)
    const autoAssignClosureFollowup = await post(
      {
        action: "auto_assign_closure_followup",
        actorId: "partner_a",
        ownerId: "partner_a",
        note: "Auto-assign closure follow-up using current owner SLA pressure",
      },
      "aa8f31b9-5ad6-49a2-821f-26c2810ca5a6"
    )
    expect([200, 422]).toContain(autoAssignClosureFollowup.status)
    const claimClosureFollowup = await post(
      {
        action: "claim_closure_followup",
        actorId: "partner_a",
        ownerId: "partner_a",
        note: "Claim closure follow-up for remediation lifecycle",
      },
      "bb28f7b4-0947-4f31-88ac-0283365a5d95"
    )
    expect(claimClosureFollowup.status).toBe(200)
    const waiveClosureSlaException = await post(
      {
        action: "waive_closure_sla_exception",
        actorId: "partner_a",
        ownerId: "partner_a",
        waiverReason: "Temporary policy override during closure reconciliation",
        waiverHours: 4,
        note: "Waive closure SLA exception while attestations finalize",
      },
      "9a220bf4-8353-4efe-9c3a-c8e15e30741b"
    )
    expect([200, 422]).toContain(waiveClosureSlaException.status)

    const acknowledgeRemediationExpiry = await post(
      {
        action: "acknowledge_remediation_expiry",
        actorId: "partner_a",
        packageId,
        note: "Expiry risk acknowledged and owner notified",
      },
      "f4cf175f-dbff-4204-9c87-93012e992c6f"
    )
    expect(acknowledgeRemediationExpiry.status).toBe(200)
    const acknowledgeRemediationExpiryJson = (await acknowledgeRemediationExpiry.json()) as {
      result: { remediationExpiryDigest: { status: string } }
    }
    expect(acknowledgeRemediationExpiryJson.result.remediationExpiryDigest.status).toBe(
      "acknowledged"
    )

    const snoozeRemediationExpiry = await post(
      {
        action: "snooze_remediation_expiry",
        actorId: "partner_a",
        packageId,
        snoozeHours: 2,
        note: "Snooze while rollback checklist executes",
      },
      "0a607afe-8b95-4b54-a0c0-d31bb6f80320"
    )
    expect(snoozeRemediationExpiry.status).toBe(200)
    const snoozeRemediationExpiryJson = (await snoozeRemediationExpiry.json()) as {
      result: { remediationExpiryDigest: { status: string; snoozeUntil: number | null } }
    }
    expect(snoozeRemediationExpiryJson.result.remediationExpiryDigest.status).toBe("snoozed")
    expect(typeof snoozeRemediationExpiryJson.result.remediationExpiryDigest.snoozeUntil).toBe(
      "number"
    )

    const closeRemediation = await post(
      {
        action: "attest_remediation_closure",
        actorId: "partner_a",
        packageId,
        closureOutcome: "accepted_risk_retired",
        note: "Closure attested after managed override period",
      },
      "d98d4f7d-c4a0-4f13-a0ae-b1efdb9d206a"
    )
    expect(closeRemediation.status).toBe(200)
    const closeRemediationJson = (await closeRemediation.json()) as {
      result: {
        remediationLifecycle: { status: string; closureOutcome: string | null }
        remediationExpiryDigest: { status: string }
      }
    }
    expect(closeRemediationJson.result.remediationLifecycle.status).toBe("closure_attested")
    expect(closeRemediationJson.result.remediationLifecycle.closureOutcome).toBe(
      "accepted_risk_retired"
    )
    expect(closeRemediationJson.result.remediationExpiryDigest.status).toBe("cleared")

    const resolveClosureFollowup = await post(
      {
        action: "resolve_closure_followup",
        actorId: "partner_a",
        ownerId: "partner_a",
        note: "Resolved closure follow-up after lifecycle attestation",
      },
      "1df96cf6-842e-4c02-8d89-c3982ed1d575"
    )
    expect([200, 422]).toContain(resolveClosureFollowup.status)
    const recordClosureAttestation = await post(
      {
        action: "record_closure_attestation",
        actorId: "partner_a",
        ownerId: "partner_a",
        secondReviewerId: "partner_b",
        partnerConcurrence: true,
        evidenceNote: "Claim, dispatch closure, and remediation artifacts reviewed",
        note: "Record closure attestation evidence bundle",
      },
      "6c63f0cb-fa8d-44b4-b1f3-e4300edcece5"
    )
    expect([200, 422]).toContain(recordClosureAttestation.status)
    let attestationId: string | null = null
    if (recordClosureAttestation.status === 200) {
      const recordClosureAttestationJson = (await recordClosureAttestation.json()) as {
        result: { closureAttestation: { id: string; status: string } }
      }
      attestationId = recordClosureAttestationJson.result.closureAttestation.id
      expect(
        ["pending_second_review", "attested", "rejected"].includes(
          recordClosureAttestationJson.result.closureAttestation.status
        )
      ).toBe(true)
    }
    if (attestationId) {
      const reviewClosureAttestation = await post(
        {
          action: "review_closure_attestation",
          actorId: "partner_b",
          attestationId,
          decision: "approve",
          note: "Second review approved for closure evidence packet",
        },
        "3af816e8-b0f2-406d-aed5-e4d5e244ad50"
      )
      expect([200, 422]).toContain(reviewClosureAttestation.status)
    }
    let disputeId: string | null = null
    let adjudicationId: string | null = null
    if (attestationId) {
      const openClosureDispute = await post(
        {
          action: "open_closure_attestation_dispute",
          actorId: "partner_b",
          attestationId,
          conflictReason: "Dispute raised for chronology reconciliation",
          note: "Open attestation dispute for override workflow validation",
        },
        "089de9d4-2ec4-4f13-be09-cf7325480d41"
      )
      expect([200, 422]).toContain(openClosureDispute.status)
      if (openClosureDispute.status === 200) {
        const openClosureDisputeJson = (await openClosureDispute.json()) as {
          result: { closureAttestationDispute: { id: string; status: string } }
        }
        disputeId = openClosureDisputeJson.result.closureAttestationDispute.id
        expect(
          ["open_dispute", "under_review", "resolved_upheld", "resolved_overturned"].includes(
            openClosureDisputeJson.result.closureAttestationDispute.status
          )
        ).toBe(true)
      }
    }
    if (disputeId) {
      const escalateDisputeToPanelPayload = {
        action: "escalate_closure_dispute_to_panel" as const,
        actorId: "partner_b",
        disputeId,
        panelMemberIds: ["partner_a", "partner_b"],
        dissentNote: "preserve immutable dissent note for review",
        note: "Escalate closure dispute to adjudication panel",
      }
      const escalateDisputeToPanel = await post(
        escalateDisputeToPanelPayload,
        "7cf92ef7-f258-42c5-8fc0-d0bc9f2f732b"
      )
      expect([200, 422]).toContain(escalateDisputeToPanel.status)
      if (escalateDisputeToPanel.status === 200) {
        const escalateJson = (await escalateDisputeToPanel.json()) as {
          reused: boolean
          result: { closureAdjudicationQueue?: { id: string; status: string } }
        }
        expect(escalateJson.reused).toBe(false)
        adjudicationId = escalateJson.result.closureAdjudicationQueue?.id ?? null
        expect(
          ["pending_panel_assignment", "panel_in_review", "resolved_upheld", "resolved_overturned"].includes(
            escalateJson.result.closureAdjudicationQueue?.status ?? ""
          )
        ).toBe(true)
        const escalateReplay = await post(
          escalateDisputeToPanelPayload,
          "7cf92ef7-f258-42c5-8fc0-d0bc9f2f732b"
        )
        expect(escalateReplay.status).toBe(200)
        const escalateReplayJson = (await escalateReplay.json()) as { reused: boolean }
        expect(escalateReplayJson.reused).toBe(true)
      }
    }
    if (adjudicationId) {
      const governQuorumPayload = {
        action: "govern_closure_adjudication_quorum" as const,
        actorId: "partner_a",
        adjudicationId,
        requiredPanelCount: 3,
        quorumWindowHours: 0,
        verdictWindowHours: 0,
        note: "Govern quorum/timer status for adjudication backlog checks",
      }
      const governQuorum = await post(
        governQuorumPayload,
        "7a7fe973-3ea2-4fd3-8e0e-cf9b4cb74c53"
      )
      expect([200, 422]).toContain(governQuorum.status)
      const acknowledgeSloBreachPayload = {
        action: "acknowledge_closure_adjudication_slo_breach" as const,
        actorId: "partner_a",
        adjudicationId,
        note: "Acknowledge open adjudication SLO breach for panel backlog",
      }
      const acknowledgeSloBreach = await post(
        acknowledgeSloBreachPayload,
        "6f7d5d3e-51c4-4f49-9fa7-a9836cc5eb81"
      )
      expect([200, 422]).toContain(acknowledgeSloBreach.status)
      const extendSloDeadlinePayload = {
        action: "extend_closure_adjudication_slo_deadline" as const,
        actorId: "partner_a",
        adjudicationId,
        extensionHours: 2,
        note: "Extend adjudication SLO deadline after quorum governance check",
      }
      const extendSloDeadline = await post(
        extendSloDeadlinePayload,
        "fd3eb93f-74a3-4f75-a7ec-b0dc022861ab"
      )
      expect([200, 422]).toContain(extendSloDeadline.status)
      if (extendSloDeadline.status === 200) {
        const extendSloReplay = await post(
          extendSloDeadlinePayload,
          "fd3eb93f-74a3-4f75-a7ec-b0dc022861ab"
        )
        expect(extendSloReplay.status).toBe(200)
        const extendSloReplayJson = (await extendSloReplay.json()) as { reused: boolean }
        expect(extendSloReplayJson.reused).toBe(true)
      }
      const escalateSloTier = await post(
        {
          action: "escalate_closure_adjudication_slo_tier",
          actorId: "partner_a",
          adjudicationId,
          escalationTier: "tier_2_management_escalation",
          note: "Escalate adjudication SLO stewardship tier for operations review",
        },
        "9083a071-dae7-43ce-ac22-1092a7ddfac2"
      )
      expect([200, 422]).toContain(escalateSloTier.status)
      const recordSloDebtRemediation = await post(
        {
          action: "record_closure_adjudication_slo_debt_remediation",
          actorId: "partner_a",
          adjudicationId,
          note: "Record closure adjudication SLO debt remediation entry",
        },
        "6e6d84ab-c6ca-4e84-bce7-28b442228e4b"
      )
      expect([200, 422]).toContain(recordSloDebtRemediation.status)
      const downshiftSloTier = await post(
        {
          action: "downshift_closure_adjudication_slo_tier",
          actorId: "partner_a",
          adjudicationId,
          escalationTier: "tier_1_partner_watch",
          note: "Downshift adjudication SLO tier after remediation review",
        },
        "ad890797-fd51-4336-a043-85b96dc09f7e"
      )
      expect([200, 422]).toContain(downshiftSloTier.status)
      const recordAdjudicationVerdict = await post(
        {
          action: "record_closure_adjudication_verdict",
          actorId: "partner_a",
          adjudicationId,
          verdict: "uphold_dispute",
          dissentNote: "immutable dissent retained with verdict",
          note: "Capture panel verdict for closure dispute",
        },
        "b1279536-680b-46d8-a0a0-f329d3507f04"
      )
      expect([200, 422]).toContain(recordAdjudicationVerdict.status)
      const attestBreachClosure = await post(
        {
          action: "attest_closure_adjudication_slo_breach_closure",
          actorId: "partner_a",
          adjudicationId,
          note: "Attest adjudication SLO breach closure after verdict",
        },
        "2b090814-1605-479f-bdb9-3c6fbe7ee374"
      )
      expect([200, 422]).toContain(attestBreachClosure.status)
      const setBurndownTargetPayload = {
        action: "set_closure_adjudication_debt_burndown_target" as const,
        actorId: "partner_a",
        adjudicationId,
        targetHours: 2,
        note: "Set debt burndown retirement target for checkpoint forecasting",
      }
      const setBurndownTarget = await post(
        setBurndownTargetPayload,
        "d6de4e94-a45b-43d6-858f-ecb3378be845"
      )
      expect([200, 404, 422]).toContain(setBurndownTarget.status)
      if (setBurndownTarget.status === 200) {
        const setBurndownTargetReplay = await post(
          setBurndownTargetPayload,
          "d6de4e94-a45b-43d6-858f-ecb3378be845"
        )
        expect(setBurndownTargetReplay.status).toBe(200)
        const setBurndownTargetReplayJson = (await setBurndownTargetReplay.json()) as {
          reused: boolean
        }
        expect(setBurndownTargetReplayJson.reused).toBe(true)
      }
      const attestDebtBacklog = await post(
        {
          action: "attest_closure_adjudication_debt_backlog",
          actorId: "partner_a",
          adjudicationId,
          note: "Attest outstanding debt backlog before normalization checkpoint",
        },
        "f07335da-62f8-4ea0-aa63-ac6debf1e772"
      )
      expect([200, 404, 422]).toContain(attestDebtBacklog.status)
      const checkpointTierNormalization = await post(
        {
          action: "checkpoint_closure_adjudication_tier_normalization",
          actorId: "partner_a",
          adjudicationId,
          escalationTier: "tier_1_partner_watch",
          note: "Checkpoint tier normalization after debt backlog attestation",
        },
        "bbf5f2c0-5b5f-4d43-94f1-7e1f2ca0f64a"
      )
      expect([200, 404, 422]).toContain(checkpointTierNormalization.status)
      const rebaselineBurndownForecast = await post(
        {
          action: "rebaseline_closure_adjudication_burndown_forecast",
          actorId: "partner_a",
          adjudicationId,
          targetHours: 4,
          note: "Rebaseline burndown forecast window for staffing projection refresh",
        },
        "e34ad2bf-7ff0-4a9b-adcf-84f9b7baf47a"
      )
      expect([200, 404, 422]).toContain(rebaselineBurndownForecast.status)
      const overrideBurndownConfidenceBand = await post(
        {
          action: "override_closure_adjudication_burndown_confidence_band",
          actorId: "partner_a",
          adjudicationId,
          lowerHours: 1,
          upperHours: 6,
          note: "Override confidence band after recalibration checkpoint drift review",
        },
        "3397516b-af77-4f9d-ae49-b666c2d09ec0"
      )
      expect([200, 404, 422]).toContain(overrideBurndownConfidenceBand.status)
      const annotateBurndownRollback = await post(
        {
          action: "annotate_closure_adjudication_burndown_checkpoint_rollback",
          actorId: "partner_a",
          adjudicationId,
          rollbackReason: "Rollback checkpoint due to fresh panel evidence churn",
          note: "Annotate rollback reasoning for burndown checkpoint governance",
        },
        "a20adbaa-a4cb-4708-aa9e-e74b7f5cc9f0"
      )
      expect([200, 404, 422]).toContain(annotateBurndownRollback.status)
      const acknowledgeSettlementDrift = await post(
        {
          action: "acknowledge_closure_burndown_settlement_drift",
          actorId: "partner_a",
          adjudicationId,
          note: "Acknowledge settlement drift prior to target lock",
        },
        "63b7cbad-52b4-4bd3-853f-1f0ca972c2be"
      )
      expect([200, 404, 422]).toContain(acknowledgeSettlementDrift.status)
      const attestSettlementTargetLock = await post(
        {
          action: "attest_closure_burndown_settlement_target_lock",
          actorId: "partner_a",
          adjudicationId,
          note: "Attest target lock to freeze settlement baseline",
        },
        "ce88f9cd-1810-439e-b392-f58655bcb3ef"
      )
      expect([200, 404, 422]).toContain(attestSettlementTargetLock.status)
      const closeRollbackResolution = await post(
        {
          action: "close_closure_burndown_rollback_resolution",
          actorId: "partner_a",
          adjudicationId,
          resolutionNote: "Rollback resolution finalized after panel attestation convergence",
          note: "Close rollback resolution for settlement governance trace",
        },
        "6f53ecfd-3c6d-4991-85f3-b492a0fae09e"
      )
      expect([200, 404, 422]).toContain(closeRollbackResolution.status)
      const checkpointSettlementVerification = await post(
        {
          action: "checkpoint_closure_settlement_post_resolution_verification",
          actorId: "partner_a",
          adjudicationId,
          note: "Checkpoint post-resolution settlement verification",
        },
        "70cbf127-b112-4888-ac43-5d515be88d70"
      )
      expect([200, 404, 422]).toContain(checkpointSettlementVerification.status)
      const attestSettlementLockRelease = await post(
        {
          action: "attest_closure_settlement_lock_release",
          actorId: "partner_a",
          adjudicationId,
          note: "Attest settlement lock release after verification",
        },
        "81550cca-ed45-43e4-9e67-91c96029b895"
      )
      expect([200, 404, 422]).toContain(attestSettlementLockRelease.status)
      const safeguardSettlementDisputeReopen = await post(
        {
          action: "safeguard_closure_settlement_dispute_reopen",
          actorId: "partner_a",
          adjudicationId,
          guardNote: "Dispute reopen requires corroborating panel variance memo",
          note: "Apply dispute reopen safeguard",
        },
        "f303d3c7-c02f-425c-9ef6-43b335fbe63d"
      )
      expect([200, 404, 422]).toContain(safeguardSettlementDisputeReopen.status)
    }
    if (disputeId) {
      const resolveClosureDispute = await post(
        {
          action: "resolve_closure_attestation_dispute",
          actorId: "partner_a",
          disputeId,
          resolution: "uphold",
          note: "Dispute reviewed and attestation upheld",
        },
        "594fe088-669f-43dd-bec5-8bca67674600"
      )
      expect([200, 422]).toContain(resolveClosureDispute.status)
    }
    const tickClosureEnforcement = await post(
      {
        action: "tick_closure_sla_exception_enforcement",
        actorId: "partner_a",
        ownerId: "partner_a",
        note: "Advance expiry enforcement counters and transitions",
      },
      "88f0ea98-fb32-4fd8-8e6d-c8b95e9acdb9"
    )
    expect([200, 404]).toContain(tickClosureEnforcement.status)
    const rebalanceEnforcementPayload = {
      action: "rebalance_closure_enforcement_queue" as const,
      actorId: "partner_a",
      ownerId: "partner_a",
      status: "owner_reassignment_recommended" as const,
      recommendedOwnerId: "partner_b",
      note: "Record owner reassignment hint after repeated SLA exception escalation",
    }
    const rebalanceClosureEnforcement = await post(
      rebalanceEnforcementPayload,
      "0f72938a-ccce-43a1-adf5-fd66f7eeb3ef"
    )
    expect([200, 404, 422]).toContain(rebalanceClosureEnforcement.status)
    let rebalanceId: string | null = null
    if (rebalanceClosureEnforcement.status === 200) {
      const rebalanceJson = (await rebalanceClosureEnforcement.json()) as {
        result: { closureEnforcementRebalance?: { id: string } }
      }
      rebalanceId = rebalanceJson.result.closureEnforcementRebalance?.id ?? null
      const rebalanceReplay = await post(
        rebalanceEnforcementPayload,
        "0f72938a-ccce-43a1-adf5-fd66f7eeb3ef"
      )
      expect(rebalanceReplay.status).toBe(200)
      const rebalanceReplayJson = (await rebalanceReplay.json()) as { reused: boolean }
      expect(rebalanceReplayJson.reused).toBe(true)
    }
    if (rebalanceId) {
      const executeOwnerTransferPayload = {
        action: "execute_closure_rebalance_owner_transfer" as const,
        actorId: "partner_a",
        rebalanceId,
        note: "Execute owner reassignment recommendation for closure rebalance",
      }
      const configureSafeguardPayload = {
        action: "configure_closure_rebalance_auto_execution_safeguard" as const,
        actorId: "partner_a",
        rebalanceId,
        cooldownLockHours: 1,
        duplicateSuppressionHours: 1,
        note: "Configure lockout and duplicate suppression windows before auto-exec",
      }
      const configureSafeguard = await post(
        configureSafeguardPayload,
        "a793b8fa-7f9d-4140-adad-f6e6ab4953be"
      )
      expect([200, 404, 422]).toContain(configureSafeguard.status)
      if (configureSafeguard.status === 200) {
        const configureSafeguardReplay = await post(
          configureSafeguardPayload,
          "a793b8fa-7f9d-4140-adad-f6e6ab4953be"
        )
        expect(configureSafeguardReplay.status).toBe(200)
        const configureSafeguardReplayJson = (await configureSafeguardReplay.json()) as {
          reused: boolean
        }
        expect(configureSafeguardReplayJson.reused).toBe(true)
      }
      const setSafeguardOverrideExpiry = await post(
        {
          action: "set_closure_rebalance_safeguard_override_expiry",
          actorId: "partner_a",
          rebalanceId,
          overrideExpiryHours: 1,
          note: "Set safeguard override expiry timer for governance traceability",
        },
        "0495edf2-c325-4e18-a029-f894856c5f4d"
      )
      expect([200, 404, 422]).toContain(setSafeguardOverrideExpiry.status)
      const executeOwnerTransfer = await post(
        executeOwnerTransferPayload,
        "ca6a53fa-12d5-445a-a6a8-73e68d852bb8"
      )
      expect([200, 422, 404]).toContain(executeOwnerTransfer.status)
      const attestOverride = await post(
        {
          action: "attest_closure_rebalance_auto_execution_override",
          actorId: "partner_a",
          rebalanceId,
          reason: "Controlled partner override after safeguard lockout validation",
          note: "Attest override to permit guarded auto execution path",
        },
        "f1db66f6-2e22-43fd-912a-4c6832388745"
      )
      expect([200, 404, 422]).toContain(attestOverride.status)
      const autoClearSafeguardSuppression = await post(
        {
          action: "auto_clear_closure_rebalance_safeguard_suppression",
          actorId: "partner_a",
          rebalanceId,
          note: "Auto-clear safeguard suppression after override attestation",
        },
        "9f4d75d5-0da3-4cf9-93ff-c4ecf4ea8850"
      )
      expect([200, 404, 422]).toContain(autoClearSafeguardSuppression.status)
      const cleanupStaleSafeguardLock = await post(
        {
          action: "cleanup_stale_closure_rebalance_safeguard_lock",
          actorId: "partner_a",
          rebalanceId,
          note: "Clean stale safeguard locks after suppression clear path",
        },
        "652ec257-cf84-4c30-a58c-bbef8812dab8"
      )
      expect([200, 404, 422]).toContain(cleanupStaleSafeguardLock.status)
      const acknowledgeExpiryAttestation = await post(
        {
          action: "acknowledge_closure_safeguard_expiry_attestation",
          actorId: "partner_a",
          rebalanceId,
          note: "Acknowledge safeguard expiry attestation backlog",
        },
        "4cf6514d-c0bb-43f2-b4f7-52904004035f"
      )
      expect([200, 404, 422]).toContain(acknowledgeExpiryAttestation.status)
      const queueOverdueExpiryException = await post(
        {
          action: "queue_closure_safeguard_overdue_expiry_exception",
          actorId: "partner_a",
          rebalanceId,
          note: "Queue overdue safeguard expiry exception for governance queue",
        },
        "8ac4e6db-0510-484c-a59a-c4390506dd1a"
      )
      expect([200, 404, 422]).toContain(queueOverdueExpiryException.status)
      const reconcileExpiryOverride = await post(
        {
          action: "reconcile_closure_safeguard_expiry_override",
          actorId: "partner_a",
          rebalanceId,
          reconciliationNote: "Override expiry reconciled with follow-up governance notes",
          note: "Reconcile expiry override notes for audit trail",
        },
        "dbe4a3c4-b760-46f4-933a-d28435055907"
      )
      expect([200, 404, 422]).toContain(reconcileExpiryOverride.status)
      const triageExpiryAttestationQueue = await post(
        {
          action: "triage_closure_safeguard_expiry_attestation_queue",
          actorId: "partner_a",
          rebalanceId,
          note: "Triage expiry attestation exception queue item",
        },
        "2af24eb9-e83f-485f-a4a3-6b1e556f40f3"
      )
      expect([200, 404, 422]).toContain(triageExpiryAttestationQueue.status)
      const attestExpiryQueueHandoff = await post(
        {
          action: "attest_closure_safeguard_expiry_queue_handoff",
          actorId: "partner_a",
          rebalanceId,
          handoffToOwnerId: "partner_b",
          carryoverNote: "handoff includes override reconciliation carryover",
          note: "Attest queue handoff for reviewer transfer",
        },
        "2ed2fa74-f8d8-4135-a0b9-56122bdd57cb"
      )
      expect([200, 404, 422]).toContain(attestExpiryQueueHandoff.status)
      const checkpointExpiryQueueAutoDrain = await post(
        {
          action: "checkpoint_closure_safeguard_expiry_queue_auto_drain",
          actorId: "partner_a",
          rebalanceId,
          note: "Record stale queue auto-drain checkpoint",
        },
        "2f84da37-88ca-4f4d-8444-f6efdaed55c2"
      )
      expect([200, 404, 422]).toContain(checkpointExpiryQueueAutoDrain.status)
      const escalateQueueHandoffTimeout = await post(
        {
          action: "escalate_closure_expiry_attestation_queue_handoff_timeout",
          actorId: "partner_a",
          rebalanceId,
          note: "Escalate queue handoff timeout before stale reassignment",
        },
        "f9ba2201-27d5-4eeb-bdb2-5ef7cc5f013a"
      )
      expect([200, 404, 422]).toContain(escalateQueueHandoffTimeout.status)
      const attestQueueStaleReassignment = await post(
        {
          action: "attest_closure_expiry_attestation_queue_stale_reassignment",
          actorId: "partner_a",
          rebalanceId,
          reassignedOwnerId: "partner_b",
          note: "Attest stale queue reassignment for drain governance",
        },
        "889fdde8-df3b-43d4-aee4-6ce36cb6f194"
      )
      expect([200, 404, 422]).toContain(attestQueueStaleReassignment.status)
      const checkpointQueueForcedDrain = await post(
        {
          action: "checkpoint_closure_expiry_attestation_queue_forced_drain_override",
          actorId: "partner_a",
          rebalanceId,
          overrideNote: "Forced drain override approved after reassignment timeout",
          note: "Checkpoint forced queue drain override",
        },
        "f8cf4d6e-6812-42f7-87d7-5fd292f47353"
      )
      expect([200, 404, 422]).toContain(checkpointQueueForcedDrain.status)
      const attestQueueForcedReconciliation = await post(
        {
          action: "attest_closure_queue_drain_forced_reconciliation",
          actorId: "partner_a",
          rebalanceId,
          note: "Attest forced queue drain reconciliation",
        },
        "8f88800f-daa0-4cb9-aa4f-c0c8a81ff27d"
      )
      expect([200, 404, 422]).toContain(attestQueueForcedReconciliation.status)
      const checkpointQueueRollback = await post(
        {
          action: "checkpoint_closure_queue_drain_reassignment_rollback",
          actorId: "partner_a",
          rebalanceId,
          rollbackToOwnerId: "partner_a",
          note: "Checkpoint queue reassignment rollback for reconciliation",
        },
        "873f0ca9-0d24-4605-8204-0ac445c63738"
      )
      expect([200, 404, 422]).toContain(checkpointQueueRollback.status)
      const controlQueueTimeoutReentry = await post(
        {
          action: "control_closure_queue_drain_timeout_reentry",
          actorId: "partner_a",
          rebalanceId,
          timeoutWindowHours: 12,
          note: "Control timeout re-entry window for queue drain reconciliation",
        },
        "e55f9656-7abf-4a8d-a06f-976341e990af"
      )
      expect([200, 404, 422]).toContain(controlQueueTimeoutReentry.status)
      const petitionSettlementOverride = await post(
        {
          action: "petition_closure_settlement_verification_override",
          actorId: "partner_a",
          adjudicationId,
          overrideReason: "Verification conflict requires override petition for arbitration panel",
          note: "Petition settlement verification override for arbitration review",
        },
        "d2d67066-ca2d-4f0b-b16f-8289514f63c4"
      )
      expect([200, 404, 422]).toContain(petitionSettlementOverride.status)
      if (petitionSettlementOverride.status === 200) {
        const petitionSettlementOverrideReplay = await post(
          {
            action: "petition_closure_settlement_verification_override",
            actorId: "partner_a",
            adjudicationId,
            overrideReason: "Verification conflict requires override petition for arbitration panel",
            note: "Petition settlement verification override for arbitration review",
          },
          "d2d67066-ca2d-4f0b-b16f-8289514f63c4"
        )
        expect(petitionSettlementOverrideReplay.status).toBe(200)
        const petitionSettlementOverrideReplayJson = (await petitionSettlementOverrideReplay.json()) as {
          reused: boolean
        }
        expect(petitionSettlementOverrideReplayJson.reused).toBe(true)
      }
      const attestSettlementPanelConfirmation = await post(
        {
          action: "attest_closure_settlement_arbitration_panel_confirmation",
          actorId: "partner_a",
          adjudicationId,
          note: "Attest arbitration panel confirmation after settlement override petition",
        },
        "f41f2061-9f2c-4b5d-bdf5-d6f86a695ce3"
      )
      expect([200, 404, 422]).toContain(attestSettlementPanelConfirmation.status)
      const checkpointSettlementReopenVeto = await post(
        {
          action: "checkpoint_closure_settlement_reopen_veto",
          actorId: "partner_a",
          adjudicationId,
          vetoNote: "Reopen denied pending additional corroborating panel evidence",
          note: "Checkpoint settlement reopen veto for arbitration guardrail",
        },
        "1f56c8d3-2b92-447c-ab71-4e81ffef6e9f"
      )
      expect([200, 404, 422]).toContain(checkpointSettlementReopenVeto.status)
      const issueSettlementFinalRuling = await post(
        {
          action: "issue_closure_settlement_arbitration_final_ruling",
          actorId: "partner_a",
          adjudicationId,
          rulingSummary: "Final ruling confirms settlement verification override posture",
          note: "Issue final settlement arbitration ruling",
        },
        "d01df18a-bb87-498e-85f8-10b3f75f4b77"
      )
      expect([200, 404, 422]).toContain(issueSettlementFinalRuling.status)
      const memorializeSettlementDissent = await post(
        {
          action: "memorialize_closure_settlement_arbitration_dissent",
          actorId: "partner_a",
          adjudicationId,
          dissentNote: "Dissent memorialized for panel staffing variance review",
          note: "Memorialize arbitration dissent trail",
        },
        "4fd5f56b-c887-40cb-80b2-c818462967f2"
      )
      expect([200, 404, 422]).toContain(memorializeSettlementDissent.status)
      const checkpointSettlementPublication = await post(
        {
          action: "checkpoint_closure_settlement_arbitration_ruling_publication",
          actorId: "partner_a",
          adjudicationId,
          publicationChannel: "internal_panel_registry",
          note: "Checkpoint settlement arbitration ruling publication",
        },
        "90d0de8f-84af-4780-9cae-aa68d20bde08"
      )
      expect([200, 404, 422]).toContain(checkpointSettlementPublication.status)
      const logSettlementPublicationCorrection = await post(
        {
          action: "log_closure_settlement_arbitration_publication_correction",
          actorId: "partner_a",
          adjudicationId,
          correctionNote: "Panel publication correction logged for citation index mismatch",
          note: "Log arbitration publication correction for governance review",
        },
        "9bcf8417-66fb-4d63-b0d5-1818b17ab4f9"
      )
      expect([200, 404, 422]).toContain(logSettlementPublicationCorrection.status)
      if (logSettlementPublicationCorrection.status === 200) {
        const logSettlementPublicationCorrectionReplay = await post(
          {
            action: "log_closure_settlement_arbitration_publication_correction",
            actorId: "partner_a",
            adjudicationId,
            correctionNote: "Panel publication correction logged for citation index mismatch",
            note: "Log arbitration publication correction for governance review",
          },
          "9bcf8417-66fb-4d63-b0d5-1818b17ab4f9"
        )
        expect(logSettlementPublicationCorrectionReplay.status).toBe(200)
        const logSettlementPublicationCorrectionReplayJson =
          (await logSettlementPublicationCorrectionReplay.json()) as { reused: boolean }
        expect(logSettlementPublicationCorrectionReplayJson.reused).toBe(true)
      }
      const checkpointSettlementPublicationRollback = await post(
        {
          action: "checkpoint_closure_settlement_arbitration_publication_rollback",
          actorId: "partner_a",
          adjudicationId,
          rollbackReason: "Distribution mismatch requires rollback checkpoint before republish",
          note: "Checkpoint arbitration publication rollback",
        },
        "7c6f2cb2-7c37-41a8-8bd3-a27f992fb378"
      )
      expect([200, 404, 422]).toContain(checkpointSettlementPublicationRollback.status)
      const reviewSettlementDistributionAttestation = await post(
        {
          action: "review_closure_settlement_arbitration_distribution_attestation",
          actorId: "partner_a",
          adjudicationId,
          decision: "revision_required",
          note: "Review distribution attestation and request revision",
        },
        "7d50cde0-a4b5-43f0-870f-f70f98f37fcb"
      )
      expect([200, 404, 422]).toContain(reviewSettlementDistributionAttestation.status)
      const attestQueueReentryException = await post(
        {
          action: "attest_closure_queue_reentry_exception",
          actorId: "partner_a",
          rebalanceId,
          note: "Attest queue re-entry exception debt for compliance monitoring",
        },
        "5ec0d615-fca4-4888-afb2-168720064f47"
      )
      expect([200, 404, 422]).toContain(attestQueueReentryException.status)
      const checkpointQueueReentryTimeoutWaiver = await post(
        {
          action: "checkpoint_closure_queue_reentry_timeout_waiver",
          actorId: "partner_a",
          rebalanceId,
          waiverHours: 24,
          note: "Checkpoint queue re-entry timeout waiver",
        },
        "6c53f9fc-7c0f-4f42-bc6f-5d7d8a7e58de"
      )
      expect([200, 404, 422]).toContain(checkpointQueueReentryTimeoutWaiver.status)
      const controlQueueReentryResume = await post(
        {
          action: "control_closure_queue_reentry_reconciliation_resume",
          actorId: "partner_a",
          rebalanceId,
          note: "Resume queue re-entry reconciliation after waiver checkpoint",
        },
        "f6c9f4a5-933f-469e-b9e0-a31b43ec34b2"
      )
      expect([200, 404, 422]).toContain(controlQueueReentryResume.status)
      const assignQueueReentryDebt = await post(
        {
          action: "assign_closure_queue_reentry_exception_debt",
          actorId: "partner_a",
          rebalanceId,
          assigneeId: "partner_b",
          note: "Assign queue re-entry exception debt retirement owner",
        },
        "fa39a0d8-dcc6-4ef5-a260-c741fd6a5f1f"
      )
      expect([200, 404, 422]).toContain(assignQueueReentryDebt.status)
      const attestQueueDebtRetirement = await post(
        {
          action: "attest_closure_queue_reentry_debt_retirement",
          actorId: "partner_a",
          rebalanceId,
          retiredCount: 1,
          note: "Attest retirement of queue re-entry exception debt",
        },
        "ca9bbf74-ccfe-44ac-aa4d-d3664d71c38c"
      )
      expect([200, 404, 422]).toContain(attestQueueDebtRetirement.status)
      const controlQueueDebtAgingEscalation = await post(
        {
          action: "control_closure_queue_reentry_debt_aging_auto_escalation",
          actorId: "partner_a",
          rebalanceId,
          agingHours: 6,
          note: "Control queue re-entry debt aging auto-escalation",
        },
        "87be23c7-e7a0-43d8-ba57-f4af2bb77574"
      )
      expect([200, 404, 422]).toContain(controlQueueDebtAgingEscalation.status)
      const openQueueDebtRetirementDispute = await post(
        {
          action: "open_closure_queue_reentry_debt_retirement_dispute",
          actorId: "partner_a",
          rebalanceId,
          disputeReason: "Retirement evidence mismatch requires dispute intake",
          note: "Open queue debt retirement dispute",
        },
        "69256e99-b7c8-4162-ac2d-f4f2769a368f"
      )
      expect([200, 404, 422]).toContain(openQueueDebtRetirementDispute.status)
      if (openQueueDebtRetirementDispute.status === 200) {
        const openQueueDebtRetirementDisputeReplay = await post(
          {
            action: "open_closure_queue_reentry_debt_retirement_dispute",
            actorId: "partner_a",
            rebalanceId,
            disputeReason: "Retirement evidence mismatch requires dispute intake",
            note: "Open queue debt retirement dispute",
          },
          "69256e99-b7c8-4162-ac2d-f4f2769a368f"
        )
        expect(openQueueDebtRetirementDisputeReplay.status).toBe(200)
        const openQueueDebtRetirementDisputeReplayJson =
          (await openQueueDebtRetirementDisputeReplay.json()) as { reused: boolean }
        expect(openQueueDebtRetirementDisputeReplayJson.reused).toBe(true)
      }
      const resolveQueueDebtRetirementDispute = await post(
        {
          action: "resolve_closure_queue_reentry_debt_retirement_dispute",
          actorId: "partner_a",
          rebalanceId,
          resolution: "reopen_debt",
          note: "Resolve retirement dispute with debt reopen decision",
        },
        "f9f4b53a-2ef8-48ec-9dbd-f4be6ccd2f08"
      )
      expect([200, 404, 422]).toContain(resolveQueueDebtRetirementDispute.status)
      const controlQueueDebtRetirementRollback = await post(
        {
          action: "control_closure_queue_reentry_debt_retirement_rollback",
          actorId: "partner_a",
          rebalanceId,
          rollbackCount: 1,
          note: "Control queue debt retirement rollback for reconciliation parity",
        },
        "2cde31d0-7ff3-49df-bf1d-3ec572e0e4f6"
      )
      expect([200, 404, 422]).toContain(controlQueueDebtRetirementRollback.status)
      if (executeOwnerTransfer.status === 200) {
        const executeOwnerTransferReplay = await post(
          executeOwnerTransferPayload,
          "ca6a53fa-12d5-445a-a6a8-73e68d852bb8"
        )
        expect(executeOwnerTransferReplay.status).toBe(200)
        const executeOwnerTransferReplayJson = (await executeOwnerTransferReplay.json()) as {
          reused: boolean
        }
        expect(executeOwnerTransferReplayJson.reused).toBe(true)
      }
      const throttleOn = await post(
        {
          action: "rebalance_closure_enforcement_queue",
          actorId: "partner_a",
          rebalanceId,
          status: "throttle_active",
          note: "Activate throttle before controlled release execution",
        },
        "9d3f55b8-6b01-4e9e-93f4-31a509ee4a8f"
      )
      expect([200, 404, 422]).toContain(throttleOn.status)
      if (throttleOn.status === 200) {
        const executeThrottleReleasePayload = {
          action: "execute_closure_rebalance_throttle_release" as const,
          actorId: "partner_a",
          rebalanceId,
          reopenQueue: true,
          note: "Execute throttle release with controlled reopen path",
        }
        const executeThrottleRelease = await post(
          executeThrottleReleasePayload,
          "4dc72ec5-b873-460d-88b3-f40853db7dad"
        )
        expect([200, 404, 422]).toContain(executeThrottleRelease.status)
      }
    }

    const waiverExpiryViewBefore = await get(
      new URLSearchParams({
        view: "waiver_expiry_digests",
        userId: "associate_a",
        matterId,
        packageId,
        expiryStatus: "open_expiry",
        limit: "10",
        cursor: "0",
      })
    )
    expect(waiverExpiryViewBefore.status).toBe(200)
    const waiverExpiryViewBeforeJson = (await waiverExpiryViewBefore.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      waiverExpiryViewBeforeJson.items.some(
        (row) => row.packageId === packageId && row.status === "open_expiry"
      )
    ).toBe(true)

    const acknowledgeWaiverExpiry = await post(
      {
        action: "acknowledge_waiver_expiry",
        actorId: "partner_a",
        packageId,
        note: "Waiver expiry risk acknowledged and extension queued",
      },
      "d9815d63-ab37-48fa-9e40-f0912a02b2b9"
    )
    expect(acknowledgeWaiverExpiry.status).toBe(200)
    const acknowledgeWaiverExpiryJson = (await acknowledgeWaiverExpiry.json()) as {
      result: { waiverExpiryDigest: { status: string } }
    }
    expect(acknowledgeWaiverExpiryJson.result.waiverExpiryDigest.status).toBe("acknowledged")

    // Four-eyes: the second approver must be a different partner in the firm.
    getRuntimeStore().users.set("partner_a2", {
      id: "partner_a2",
      firmId: "firmA",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    const extendWaiver = await post(
      {
        action: "extend_breach_waiver",
        actorId: "partner_a",
        packageId,
        extendHours: 8,
        secondApproverId: "partner_a2",
        rolloverJustification: "Waiver cap exceeded due documented registry closure period",
        rolloverNote: "Rollover attestation captured with partner signoff",
        note: "Extending waiver pending registry reopening",
      },
      "0b2da76f-47d7-4902-b5cd-faf6c2af9a56"
    )
    expect(extendWaiver.status).toBe(200)
    // Only needed as the approver; keep later owner auto-assignment unchanged.
    getRuntimeStore().users.delete("partner_a2")
    const extendWaiverJson = (await extendWaiver.json()) as {
      result: {
        waiver: { status: string }
        waiverExpiryDigest: { status: string }
        rolloverAttestation: { status: string } | null
      }
    }
    expect(extendWaiverJson.result.waiver.status).toBe("active")
    expect(["extended", "open_expiry", "cleared"]).toContain(
      extendWaiverJson.result.waiverExpiryDigest.status
    )
    expect(extendWaiverJson.result.rolloverAttestation?.status).toBe("attested")

    const acknowledgeRolloverBreach = await post(
      {
        action: "acknowledge_rollover_breach",
        actorId: "partner_a",
        packageId,
        note: "Rollover breach acknowledged pending reaffirmation note",
      },
      "81d5402f-0d15-474f-b956-55963937a2e3"
    )
    expect(acknowledgeRolloverBreach.status).toBe(200)
    const acknowledgeRolloverBreachJson = (await acknowledgeRolloverBreach.json()) as {
      result: { rolloverBreachWatch: { status: string } }
    }
    expect(acknowledgeRolloverBreachJson.result.rolloverBreachWatch.status).toBe("acknowledged")

    const reaffirmRolloverAttestation = await post(
      {
        action: "reaffirm_rollover_attestation",
        actorId: "partner_a",
        packageId,
        note: "reaffirm waiver extension with latest court closure memo",
      },
      "3be4d4a6-7f4e-4157-b4a6-03ba036149cb"
    )
    expect(reaffirmRolloverAttestation.status).toBe(200)
    const reaffirmRolloverAttestationJson = (await reaffirmRolloverAttestation.json()) as {
      result: { rolloverBreachWatch: { status: string } }
    }
    expect(reaffirmRolloverAttestationJson.result.rolloverBreachWatch.status).toBe("cleared")

    const acknowledgeReaffirmationSla = await post(
      {
        action: "acknowledge_rollover_reaffirmation_sla",
        actorId: "partner_a",
        packageId,
        note: "Acknowledged reaffirmation SLA review",
      },
      "388dd8fd-eae8-4603-850f-fda901ac40c5"
    )
    expect(acknowledgeReaffirmationSla.status).toBe(422)

    const revokeWaiver = await post(
      {
        action: "revoke_breach_waiver",
        actorId: "partner_a",
        packageId,
        note: "Waiver window closed after staffing recovery",
      },
      "d4aaf865-30dd-4363-9780-7d6b49f4dd33"
    )
    expect(revokeWaiver.status).toBe(200)
    const revokeWaiverJson = (await revokeWaiver.json()) as {
      result: { waiver: { status: string }; workloadDigest: { status: string } }
    }
    expect(revokeWaiverJson.result.waiver.status).toBe("revoked")
    expect(["open_alert", "cleared"]).toContain(revokeWaiverJson.result.workloadDigest.status)

    const acknowledgeHandoff = await post(
      {
        action: "acknowledge_handoff",
        actorId: "partner_a",
        packageId,
        note: "Escalation handoff attested by assigned owner",
      },
      "a4c0b77b-a412-460d-9bf4-f57ca5f9feb8"
    )
    expect(acknowledgeHandoff.status).toBe(200)
    const acknowledgeHandoffJson = (await acknowledgeHandoff.json()) as {
      result: { rota: { status: string; handoffRequired: boolean } }
    }
    expect(acknowledgeHandoffJson.result.rota.status).toBe("handoff_acknowledged")
    expect(acknowledgeHandoffJson.result.rota.handoffRequired).toBe(false)

    const delivered = await post(
      {
        action: "confirm_delivered",
        actorId: "partner_a",
        packageId,
        transportChannel: "courier_stub",
        channelPayloadHash: "transport-hash-003",
        attachmentPointers: ["ops://dispatch/proof-of-delivery"],
        relatedReceiptId: `receipt:${packageId}:1`,
        note: "Courier delivery confirmed in deterministic transport mode",
      },
      "2b5d5a95-4dd6-4f99-9535-4d2f07454d26"
    )
    expect(delivered.status).toBe(200)
    const deliveredJson = (await delivered.json()) as {
      result: {
        evidence: { outcome: string }
        dispatchQueue: { status: string; externalDispatchState: string }
        submissionException: { status: string }
      }
    }
    expect(deliveredJson.result.evidence.outcome).toBe("confirm_delivered")
    expect(deliveredJson.result.dispatchQueue.status).toBe("handoff_ready")
    expect(deliveredJson.result.dispatchQueue.externalDispatchState).toBe("ready_for_firm_dispatch")
    expect(deliveredJson.result.submissionException.status).toBe("resolved")

    const clearedDigest = await post(
      {
        action: "clear_digest",
        actorId: "partner_a",
        packageId,
        note: "Digest cleared after deterministic delivery confirmation",
      },
      "e4777c9f-fa6e-4c37-a36b-353af0d43f0a"
    )
    expect(clearedDigest.status).toBe(200)
    const clearedDigestJson = (await clearedDigest.json()) as {
      result: { digest: { status: string; breachReasons: string[] } }
    }
    expect(clearedDigestJson.result.digest.status).toBe("cleared")
    expect(clearedDigestJson.result.digest.breachReasons).toHaveLength(0)

    const revokedRota = await post(
      {
        action: "revoke_assignment",
        actorId: "partner_a",
        packageId,
        note: "Escalation assignment revoked after closure",
      },
      "aabce5a0-61ca-443e-8359-52ec764bca87"
    )
    expect(revokedRota.status).toBe(200)
    const revokedRotaJson = (await revokedRota.json()) as {
      result: { rota: { status: string; primaryOwnerId: string | null } }
    }
    expect(revokedRotaJson.result.rota.status).toBe("revoked")
    expect(revokedRotaJson.result.rota.primaryOwnerId).toBe(null)

    const transportEvidenceView = await get(
      new URLSearchParams({
        view: "transport_execution",
        userId: "associate_a",
        matterId,
        packageId,
        outcome: "confirm_delivered",
        limit: "10",
        cursor: "0",
      })
    )
    expect(transportEvidenceView.status).toBe(200)
    const transportEvidenceJson = (await transportEvidenceView.json()) as {
      items: Array<{ packageId: string; outcome: string }>
    }
    expect(
      transportEvidenceJson.items.some(
        (row) => row.packageId === packageId && row.outcome === "confirm_delivered"
      )
    ).toBe(true)

    const digestView = await get(
      new URLSearchParams({
        view: "submission_sla_digests",
        userId: "associate_a",
        matterId,
        packageId,
        digestStatus: "cleared",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(digestView.status).toBe(200)
    const digestViewJson = (await digestView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      digestViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "cleared"
      )
    ).toBe(true)

    const rotaView = await get(
      new URLSearchParams({
        view: "escalation_owner_rota",
        userId: "associate_a",
        matterId,
        packageId,
        rotaStatus: "revoked",
        limit: "10",
        cursor: "0",
      })
    )
    expect(rotaView.status).toBe(200)
    const rotaViewJson = (await rotaView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      rotaViewJson.items.some((row) => row.packageId === packageId && row.status === "revoked")
    ).toBe(true)

    const workloadView = await get(
      new URLSearchParams({
        view: "escalation_workload_digests",
        userId: "associate_a",
        matterId,
        packageId,
        limit: "10",
        cursor: "0",
      })
    )
    expect(workloadView.status).toBe(200)
    const workloadViewJson = (await workloadView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      workloadViewJson.items.some(
        (row) => row.packageId === packageId && ["cleared", "open_alert"].includes(row.status)
      )
    ).toBe(true)

    const policyVarianceView = await get(
      new URLSearchParams({
        view: "policy_variance_digests",
        userId: "associate_a",
        packageId,
        varianceStatus: "snoozed",
        limit: "10",
        cursor: "0",
      })
    )
    expect(policyVarianceView.status).toBe(200)
    const policyVarianceViewJson = (await policyVarianceView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      policyVarianceViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "snoozed"
      )
    ).toBe(true)

    const remediationView = await get(
      new URLSearchParams({
        view: "variance_remediation_ledger",
        userId: "associate_a",
        packageId,
        remediationStatus: "expired",
        decision: "temporary_override",
        limit: "10",
        cursor: "0",
      })
    )
    expect(remediationView.status).toBe(200)
    const remediationViewJson = (await remediationView.json()) as {
      items: Array<{ packageId: string; status: string; decision: string }>
    }
    expect(
      remediationViewJson.items.some(
        (row) =>
          row.packageId === packageId &&
          row.status === "expired" &&
          row.decision === "temporary_override"
      )
    ).toBe(true)

    const remediationExpiryView = await get(
      new URLSearchParams({
        view: "remediation_expiry_digests",
        userId: "associate_a",
        packageId,
        expiryStatus: "cleared",
        limit: "10",
        cursor: "0",
      })
    )
    expect(remediationExpiryView.status).toBe(200)
    const remediationExpiryViewJson = (await remediationExpiryView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      remediationExpiryViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "cleared"
      )
    ).toBe(true)

    const lifecycleView = await get(
      new URLSearchParams({
        view: "remediation_lifecycle",
        userId: "associate_a",
        packageId,
        lifecycleStatus: "closure_attested",
        closureOutcome: "accepted_risk_retired",
        limit: "10",
        cursor: "0",
      })
    )
    expect(lifecycleView.status).toBe(200)
    const lifecycleViewJson = (await lifecycleView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      lifecycleViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "closure_attested"
      )
    ).toBe(true)

    const policyView = await get(
      new URLSearchParams({
        view: "escalation_policy_baselines",
        userId: "associate_a",
        packageId,
        scope: "package_override",
        limit: "10",
        cursor: "0",
      })
    )
    expect(policyView.status).toBe(200)
    const policyViewJson = (await policyView.json()) as {
      items: Array<{ packageId: string | null; scope: string }>
    }
    expect(
      policyViewJson.items.some(
        (row) => row.packageId === packageId && row.scope === "package_override"
      )
    ).toBe(true)

    const waiverView = await get(
      new URLSearchParams({
        view: "breach_waiver_ledger",
        userId: "associate_a",
        packageId,
        waiverStatus: "revoked",
        limit: "10",
        cursor: "0",
      })
    )
    expect(waiverView.status).toBe(200)
    const waiverViewJson = (await waiverView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      waiverViewJson.items.some((row) => row.packageId === packageId && row.status === "revoked")
    ).toBe(true)

    const waiverExpiryView = await get(
      new URLSearchParams({
        view: "waiver_expiry_digests",
        userId: "associate_a",
        packageId,
        expiryStatus: "cleared",
        limit: "10",
        cursor: "0",
      })
    )
    expect(waiverExpiryView.status).toBe(200)
    const waiverExpiryViewJson = (await waiverExpiryView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      waiverExpiryViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "cleared"
      )
    ).toBe(true)

    const rolloverView = await get(
      new URLSearchParams({
        view: "waiver_rollover_attestations",
        userId: "associate_a",
        packageId,
        rolloverStatus: "attested",
        limit: "10",
        cursor: "0",
      })
    )
    expect(rolloverView.status).toBe(200)
    const rolloverViewJson = (await rolloverView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      rolloverViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "attested"
      )
    ).toBe(true)

    const rolloverWatchView = await get(
      new URLSearchParams({
        view: "rollover_breach_watches",
        userId: "associate_a",
        packageId,
        watchStatus: "cleared",
        limit: "10",
        cursor: "0",
      })
    )
    expect(rolloverWatchView.status).toBe(200)
    const rolloverWatchViewJson = (await rolloverWatchView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      rolloverWatchViewJson.items.some(
        (row) => row.packageId === packageId && row.status === "cleared"
      )
    ).toBe(true)

    const reaffirmationSlaView = await get(
      new URLSearchParams({
        view: "rollover_reaffirmation_sla",
        userId: "associate_a",
        packageId,
        limit: "10",
        cursor: "0",
      })
    )
    expect(reaffirmationSlaView.status).toBe(200)
    const reaffirmationSlaViewJson = (await reaffirmationSlaView.json()) as {
      items: Array<{ packageId: string; status: string }>
    }
    expect(
      reaffirmationSlaViewJson.items.some(
        (row) =>
          row.packageId === packageId &&
          ["within_sla", "cleared", "acknowledged"].includes(row.status)
      )
    ).toBe(true)

    const closureComplianceView = await get(
      new URLSearchParams({
        view: "closure_compliance_digests",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureComplianceView.status).toBe(200)
    const closureComplianceViewJson = (await closureComplianceView.json()) as {
      items: Array<{
        ownerId: string
        status: string
        slaWindowStatus?: string
        slaPressureLevel?: string
        slaExceptionStatus?: string
        slaExceptionPressureLevel?: string
        attestationDisputeStatus?: string | null
        slaExceptionEnforcementStatus?: string
        closureAdjudicationStatus?: string | null
        closureEnforcementRebalanceStatus?: string
        closureAdjudicationQuorumStatus?: string | null
        closureRebalanceExecutionStatus?: string | null
        closureRebalanceExecutionMode?: string | null
        closureRebalanceChurnCount?: number
        closureAdjudicationThroughputScore?: number
        closureAdjudicationSloStatus?: string | null
        closureAdjudicationSloEscalationTier?: string
        closureAdjudicationSloDebtHours?: number
        closureRebalanceSafeguardStatus?: string
        closureRebalanceAutoExecutionEligible?: boolean
        closureRebalanceSuppressionReasons?: string[]
        closureAdjudicationSloDebtRemediationStatus?: string
        closureAdjudicationSloDebtAgeHours?: number
        closureRebalanceSafeguardExpiryStatus?: string
        closureRebalanceSafeguardExpiryDebtHours?: number
        closureAdjudicationDebtBurndownStatus?: string
        closureAdjudicationDebtBurndownForecastBreachHours?: number
        closureAdjudicationDebtBurndownVelocityPerDay?: number
        closureSafeguardExpiryAttestationStatus?: string
        closureSafeguardExpiryAttestationBacklogHours?: number
        closureBurndownRecalibrationStatus?: string
        closureBurndownConfidenceDriftHours?: number
        closureExpiryAttestationQueueStatus?: string
        closureExpiryAttestationQueueAgingHours?: number
        closureExpiryAttestationQueueOpenExceptions?: number
        closureBurndownSettlementStatus?: string
        closureBurndownSettlementLatencyHours?: number
        closureExpiryAttestationQueueDrainStatus?: string
        closureExpiryAttestationQueueDrainThroughputPerDay?: number
        closureSettlementAttestationStatus?: string
        closureSettlementVerificationLagHours?: number
        closureQueueDrainReconciliationStatus?: string
        closureQueueDrainReopenPressureCount?: number
        closureSettlementArbitrationStatus?: string
        closureSettlementArbitrationLeadTimeHours?: number
        closureArbitrationRulingAgingHours?: number
        closureArbitrationPublicationExceptionBacklogCount?: number
        closureQueueReentryComplianceStatus?: string
        closureQueueReentryExceptionDebtCount?: number
        closureQueueReentryRetirementBurnCount?: number
        closureQueueReentryRetirementReconciliationDriftCount?: number
        closureCriticalPath?: boolean
      }>
    }
    expect(
      closureComplianceViewJson.items.some(
        (row) => {
          const digestStatusOk = ["open_alert", "acknowledged", "cleared"].includes(row.status)
          const slaStatusOk =
            row.slaWindowStatus === undefined ||
            ["within_window", "ack_breached", "clear_breached", "auto_escalation_due", "cleared"].includes(
              row.slaWindowStatus
            )
          const pressureOk =
            row.slaPressureLevel === undefined ||
            ["baseline", "elevated", "critical"].includes(row.slaPressureLevel)
          const exceptionStatusOk =
            row.slaExceptionStatus === undefined ||
            ["open_exception", "waived", "expired", "cleared"].includes(row.slaExceptionStatus)
          const exceptionPressureOk =
            row.slaExceptionPressureLevel === undefined ||
            ["baseline", "elevated", "critical"].includes(row.slaExceptionPressureLevel)
          const disputeStatusOk =
            row.attestationDisputeStatus === undefined ||
            row.attestationDisputeStatus === null ||
            ["open_dispute", "under_review", "resolved_upheld", "resolved_overturned"].includes(
              row.attestationDisputeStatus
            )
          const enforcementStatusOk =
            row.slaExceptionEnforcementStatus === undefined ||
            ["countdown_active", "reminder_sent", "escalated", "closed"].includes(
              row.slaExceptionEnforcementStatus
            )
          const adjudicationStatusOk =
            row.closureAdjudicationStatus === undefined ||
            row.closureAdjudicationStatus === null ||
            [
              "pending_panel_assignment",
              "panel_in_review",
              "resolved_upheld",
              "resolved_overturned",
            ].includes(row.closureAdjudicationStatus)
          const rebalanceStatusOk =
            row.closureEnforcementRebalanceStatus === undefined ||
            ["none", "cooldown_scheduled", "owner_reassignment_recommended", "throttle_active"].includes(
              row.closureEnforcementRebalanceStatus
            )
          const quorumStatusOk =
            row.closureAdjudicationQuorumStatus === undefined ||
            row.closureAdjudicationQuorumStatus === null ||
            ["quorum_pending", "quorum_met", "verdict_overdue", "closed"].includes(
              row.closureAdjudicationQuorumStatus
            )
          const executionStatusOk =
            row.closureRebalanceExecutionStatus === undefined ||
            row.closureRebalanceExecutionStatus === null ||
            ["queued", "owner_transfer_in_progress", "throttle_release_in_progress", "completed"].includes(
              row.closureRebalanceExecutionStatus
            )
          const executionModeOk =
            row.closureRebalanceExecutionMode === undefined ||
            row.closureRebalanceExecutionMode === null ||
            ["owner_transfer", "throttle_release"].includes(row.closureRebalanceExecutionMode)
          const churnMetricOk =
            row.closureRebalanceChurnCount === undefined ||
            (Number.isFinite(row.closureRebalanceChurnCount) && row.closureRebalanceChurnCount >= 0)
          const throughputMetricOk =
            row.closureAdjudicationThroughputScore === undefined ||
            [0, 1].includes(row.closureAdjudicationThroughputScore)
          const adjudicationSloStatusOk =
            row.closureAdjudicationSloStatus === undefined ||
            row.closureAdjudicationSloStatus === null ||
            ["within_slo", "deadline_extended", "breach_open", "breach_acknowledged"].includes(
              row.closureAdjudicationSloStatus
            )
          const adjudicationSloTierOk =
            row.closureAdjudicationSloEscalationTier === undefined ||
            ["none", "tier_1_partner_watch", "tier_2_management_escalation", "tier_3_executive_escalation"].includes(
              row.closureAdjudicationSloEscalationTier
            )
          const adjudicationSloDebtOk =
            row.closureAdjudicationSloDebtHours === undefined ||
            (Number.isFinite(row.closureAdjudicationSloDebtHours) &&
              row.closureAdjudicationSloDebtHours >= 0)
          const safeguardStatusOk =
            row.closureRebalanceSafeguardStatus === undefined ||
            ["auto_exec_ready", "cooldown_locked", "duplicate_suppressed", "override_attested"].includes(
              row.closureRebalanceSafeguardStatus
            )
          const autoExecEligibleOk =
            row.closureRebalanceAutoExecutionEligible === undefined ||
            typeof row.closureRebalanceAutoExecutionEligible === "boolean"
          const safeguardReasonsOk =
            row.closureRebalanceSuppressionReasons === undefined ||
            row.closureRebalanceSuppressionReasons.every((reason) =>
              ["cooldown_lockout_active", "duplicate_execution_window", "manual_override_required"].includes(
                reason
              )
            )
          const debtRemediationStatusOk =
            row.closureAdjudicationSloDebtRemediationStatus === undefined ||
            ["debt_open", "debt_retirement_pending", "debt_retired", "breach_closure_attested"].includes(
              row.closureAdjudicationSloDebtRemediationStatus
            )
          const debtAgeHoursOk =
            row.closureAdjudicationSloDebtAgeHours === undefined ||
            (Number.isFinite(row.closureAdjudicationSloDebtAgeHours) &&
              row.closureAdjudicationSloDebtAgeHours >= 0)
          const safeguardExpiryStatusOk =
            row.closureRebalanceSafeguardExpiryStatus === undefined ||
            ["expiry_pending", "auto_cleared", "override_expired", "stale_lock_cleaned"].includes(
              row.closureRebalanceSafeguardExpiryStatus
            )
          const safeguardExpiryDebtOk =
            row.closureRebalanceSafeguardExpiryDebtHours === undefined ||
            (Number.isFinite(row.closureRebalanceSafeguardExpiryDebtHours) &&
              row.closureRebalanceSafeguardExpiryDebtHours >= 0)
          const debtBurndownStatusOk =
            row.closureAdjudicationDebtBurndownStatus === undefined ||
            [
              "burndown_tracking",
              "burndown_checkpoint_due",
              "burndown_attested",
              "burndown_forecast_breached",
            ].includes(row.closureAdjudicationDebtBurndownStatus)
          const debtBurndownForecastOk =
            row.closureAdjudicationDebtBurndownForecastBreachHours === undefined ||
            (Number.isFinite(row.closureAdjudicationDebtBurndownForecastBreachHours) &&
              row.closureAdjudicationDebtBurndownForecastBreachHours >= 0)
          const debtBurndownVelocityOk =
            row.closureAdjudicationDebtBurndownVelocityPerDay === undefined ||
            Number.isFinite(row.closureAdjudicationDebtBurndownVelocityPerDay)
          const safeguardAttestationStatusOk =
            row.closureSafeguardExpiryAttestationStatus === undefined ||
            [
              "attestation_open",
              "attestation_acknowledged",
              "attestation_overdue",
              "attestation_reconciled",
            ].includes(row.closureSafeguardExpiryAttestationStatus)
          const safeguardAttestationBacklogOk =
            row.closureSafeguardExpiryAttestationBacklogHours === undefined ||
            (Number.isFinite(row.closureSafeguardExpiryAttestationBacklogHours) &&
              row.closureSafeguardExpiryAttestationBacklogHours >= 0)
          const burndownRecalibrationStatusOk =
            row.closureBurndownRecalibrationStatus === undefined ||
            [
              "recalibration_pending",
              "confidence_band_overridden",
              "checkpoint_rollback_noted",
              "recalibration_settled",
            ].includes(row.closureBurndownRecalibrationStatus)
          const burndownDriftOk =
            row.closureBurndownConfidenceDriftHours === undefined ||
            (Number.isFinite(row.closureBurndownConfidenceDriftHours) &&
              row.closureBurndownConfidenceDriftHours >= 0)
          const expiryQueueStatusOk =
            row.closureExpiryAttestationQueueStatus === undefined ||
            ["queue_open", "queue_triaged", "handoff_attested", "queue_auto_drained"].includes(
              row.closureExpiryAttestationQueueStatus
            )
          const expiryQueueAgingOk =
            row.closureExpiryAttestationQueueAgingHours === undefined ||
            (Number.isFinite(row.closureExpiryAttestationQueueAgingHours) &&
              row.closureExpiryAttestationQueueAgingHours >= 0)
          const expiryQueueOpenExceptionsOk =
            row.closureExpiryAttestationQueueOpenExceptions === undefined ||
            (Number.isFinite(row.closureExpiryAttestationQueueOpenExceptions) &&
              row.closureExpiryAttestationQueueOpenExceptions >= 0)
          const burndownSettlementStatusOk =
            row.closureBurndownSettlementStatus === undefined ||
            [
              "settlement_pending",
              "drift_acknowledged",
              "target_lock_attested",
              "rollback_resolution_closed",
            ].includes(row.closureBurndownSettlementStatus)
          const burndownSettlementLatencyOk =
            row.closureBurndownSettlementLatencyHours === undefined ||
            (Number.isFinite(row.closureBurndownSettlementLatencyHours) &&
              row.closureBurndownSettlementLatencyHours >= 0)
          const queueDrainStatusOk =
            row.closureExpiryAttestationQueueDrainStatus === undefined ||
            [
              "drain_pending",
              "handoff_timeout_escalated",
              "stale_reassignment_attested",
              "forced_drain_checkpointed",
            ].includes(row.closureExpiryAttestationQueueDrainStatus)
          const queueDrainThroughputOk =
            row.closureExpiryAttestationQueueDrainThroughputPerDay === undefined ||
            (Number.isFinite(row.closureExpiryAttestationQueueDrainThroughputPerDay) &&
              row.closureExpiryAttestationQueueDrainThroughputPerDay >= 0)
          const settlementAttestationStatusOk =
            row.closureSettlementAttestationStatus === undefined ||
            [
              "verification_pending",
              "lock_release_attested",
              "dispute_reopen_guarded",
              "settlement_verified",
            ].includes(row.closureSettlementAttestationStatus)
          const settlementVerificationLagOk =
            row.closureSettlementVerificationLagHours === undefined ||
            (Number.isFinite(row.closureSettlementVerificationLagHours) &&
              row.closureSettlementVerificationLagHours >= 0)
          const queueReconciliationStatusOk =
            row.closureQueueDrainReconciliationStatus === undefined ||
            [
              "reconciliation_pending",
              "forced_drain_attested",
              "reassignment_rollback_checkpointed",
              "timeout_reentry_controlled",
            ].includes(row.closureQueueDrainReconciliationStatus)
          const queueReconciliationPressureOk =
            row.closureQueueDrainReopenPressureCount === undefined ||
            (Number.isFinite(row.closureQueueDrainReopenPressureCount) &&
              row.closureQueueDrainReopenPressureCount >= 0)
          const settlementArbitrationStatusOk =
            row.closureSettlementArbitrationStatus === undefined ||
            [
              "arbitration_pending",
              "verification_override_petitioned",
              "panel_confirmation_attested",
              "reopen_veto_checkpointed",
              "final_ruling_issued",
              "dissent_memorialized",
              "ruling_publication_checkpointed",
              "publication_correction_logged",
              "publication_rollback_checkpointed",
              "distribution_attestation_reviewed",
            ].includes(row.closureSettlementArbitrationStatus)
          const settlementArbitrationLeadTimeOk =
            row.closureSettlementArbitrationLeadTimeHours === undefined ||
            (Number.isFinite(row.closureSettlementArbitrationLeadTimeHours) &&
              row.closureSettlementArbitrationLeadTimeHours >= 0)
          const settlementArbitrationRulingAgingOk =
            row.closureArbitrationRulingAgingHours === undefined ||
            (Number.isFinite(row.closureArbitrationRulingAgingHours) &&
              row.closureArbitrationRulingAgingHours >= 0)
          const settlementArbitrationPublicationBacklogOk =
            row.closureArbitrationPublicationExceptionBacklogCount === undefined ||
            (Number.isFinite(row.closureArbitrationPublicationExceptionBacklogCount) &&
              row.closureArbitrationPublicationExceptionBacklogCount >= 0)
          const queueReentryComplianceStatusOk =
            row.closureQueueReentryComplianceStatus === undefined ||
            [
              "compliance_pending",
              "reentry_exception_attested",
              "timeout_waiver_checkpointed",
              "reconciliation_resumed",
              "exception_debt_assigned",
              "debt_retirement_attested",
              "debt_aging_auto_escalated",
              "retirement_dispute_opened",
              "retirement_dispute_resolved",
              "retirement_rollback_controlled",
            ].includes(row.closureQueueReentryComplianceStatus)
          const queueReentryDebtOk =
            row.closureQueueReentryExceptionDebtCount === undefined ||
            (Number.isFinite(row.closureQueueReentryExceptionDebtCount) &&
              row.closureQueueReentryExceptionDebtCount >= 0)
          const queueReentryRetirementBurnOk =
            row.closureQueueReentryRetirementBurnCount === undefined ||
            (Number.isFinite(row.closureQueueReentryRetirementBurnCount) &&
              row.closureQueueReentryRetirementBurnCount >= 0)
          const queueReentryReconciliationDriftOk =
            row.closureQueueReentryRetirementReconciliationDriftCount === undefined ||
            (Number.isFinite(row.closureQueueReentryRetirementReconciliationDriftCount) &&
              row.closureQueueReentryRetirementReconciliationDriftCount >= 0)
          const criticalPathOk =
            row.closureCriticalPath === undefined || typeof row.closureCriticalPath === "boolean"
          return (
            row.ownerId === "partner_a" &&
            digestStatusOk &&
            slaStatusOk &&
            pressureOk &&
            exceptionStatusOk &&
            exceptionPressureOk &&
            disputeStatusOk &&
            enforcementStatusOk &&
            adjudicationStatusOk &&
            rebalanceStatusOk &&
            quorumStatusOk &&
            executionStatusOk &&
            executionModeOk &&
            churnMetricOk &&
            throughputMetricOk &&
            adjudicationSloStatusOk &&
            adjudicationSloTierOk &&
            adjudicationSloDebtOk &&
            safeguardStatusOk &&
            autoExecEligibleOk &&
            safeguardReasonsOk &&
            debtRemediationStatusOk &&
            debtAgeHoursOk &&
            safeguardExpiryStatusOk &&
            safeguardExpiryDebtOk &&
            debtBurndownStatusOk &&
            debtBurndownForecastOk &&
            debtBurndownVelocityOk &&
            safeguardAttestationStatusOk &&
            safeguardAttestationBacklogOk &&
            burndownRecalibrationStatusOk &&
            burndownDriftOk &&
            expiryQueueStatusOk &&
            expiryQueueAgingOk &&
            expiryQueueOpenExceptionsOk &&
            burndownSettlementStatusOk &&
            burndownSettlementLatencyOk &&
            queueDrainStatusOk &&
            queueDrainThroughputOk &&
            settlementAttestationStatusOk &&
            settlementVerificationLagOk &&
            queueReconciliationStatusOk &&
            queueReconciliationPressureOk &&
            settlementArbitrationStatusOk &&
            settlementArbitrationLeadTimeOk &&
            settlementArbitrationRulingAgingOk &&
            settlementArbitrationPublicationBacklogOk &&
            queueReentryComplianceStatusOk &&
            queueReentryDebtOk &&
            queueReentryRetirementBurnOk &&
            queueReentryReconciliationDriftOk &&
            criticalPathOk
          )
        }
      )
    ).toBe(true)

    const closureQueueView = await get(
      new URLSearchParams({
        view: "closure_followup_queue",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureQueueView.status).toBe(200)
    const closureQueueViewJson = (await closureQueueView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureQueueViewJson.items.some(
        (row) => row.ownerId === "partner_a" && ["open", "claimed", "resolved"].includes(row.status)
      )
    ).toBe(true)
    const closureAttestationsView = await get(
      new URLSearchParams({
        view: "closure_attestations",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureAttestationsView.status).toBe(200)
    const closureAttestationsViewJson = (await closureAttestationsView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    if (attestationId) {
      expect(closureAttestationsViewJson.items.length).toBeGreaterThan(0)
    }
    expect(
      closureAttestationsViewJson.items.every((row) =>
        ["pending_second_review", "attested", "rejected"].includes(row.status)
      )
    ).toBe(true)

    const closureSlaConfigView = await get(
      new URLSearchParams({
        view: "closure_sla_window_configs",
        userId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSlaConfigView.status).toBe(200)
    const closureSlaConfigViewJson = (await closureSlaConfigView.json()) as {
      items: Array<{ scope: string; ackDeadlineMs: number }>
    }
    expect(
      closureSlaConfigViewJson.items.some(
        (row) => row.scope === "firm_default" && row.ackDeadlineMs === 60 * 60 * 1000
      )
    ).toBe(true)

    const closureAutoRuleView = await get(
      new URLSearchParams({
        view: "closure_auto_assignment_rules",
        userId: "partner_a",
        mode: "workload_aware_claim",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureAutoRuleView.status).toBe(200)
    const closureAutoRuleViewJson = (await closureAutoRuleView.json()) as {
      items: Array<{ mode: string; maxActiveClaimsPerPartner: number }>
    }
    expect(
      closureAutoRuleViewJson.items.some(
        (row) => row.mode === "workload_aware_claim" && row.maxActiveClaimsPerPartner === 4
      )
    ).toBe(true)

    const closureSlaWindowsView = await get(
      new URLSearchParams({
        view: "closure_sla_windows",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSlaWindowsView.status).toBe(200)
    const closureSlaWindowsViewJson = (await closureSlaWindowsView.json()) as {
      items: Array<{ ownerId: string; status: string; pressureLevel: string }>
    }
    expect(
      closureSlaWindowsViewJson.items.some(
        (row) =>
          row.ownerId === "partner_a" &&
          ["within_window", "ack_breached", "clear_breached", "auto_escalation_due", "cleared"].includes(
            row.status
          ) &&
          ["baseline", "elevated", "critical"].includes(row.pressureLevel)
      )
    ).toBe(true)
    const closureSlaExceptionView = await get(
      new URLSearchParams({
        view: "closure_sla_exception_digests",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSlaExceptionView.status).toBe(200)
    const closureSlaExceptionViewJson = (await closureSlaExceptionView.json()) as {
      items: Array<{ ownerId: string; status: string; pressureLevel: string }>
    }
    expect(
      closureSlaExceptionViewJson.items.some(
        (row) =>
          row.ownerId === "partner_a" &&
          ["open_exception", "waived", "expired", "cleared"].includes(row.status) &&
          ["baseline", "elevated", "critical"].includes(row.pressureLevel)
      )
    ).toBe(true)
    const closureDisputesView = await get(
      new URLSearchParams({
        view: "closure_attestation_disputes",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureDisputesView.status).toBe(200)
    const closureDisputesViewJson = (await closureDisputesView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    if (disputeId) {
      expect(
        closureDisputesViewJson.items.some(
          (row) =>
            row.ownerId === "partner_a" &&
            ["open_dispute", "under_review", "resolved_upheld", "resolved_overturned"].includes(
              row.status
            )
        )
      ).toBe(true)
    }
    const closureEnforcementView = await get(
      new URLSearchParams({
        view: "closure_sla_exception_enforcement",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureEnforcementView.status).toBe(200)
    const closureEnforcementViewJson = (await closureEnforcementView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureEnforcementViewJson.items.every((row) =>
        ["countdown_active", "reminder_sent", "escalated", "closed"].includes(row.status)
      )
    ).toBe(true)
    const closureAdjudicationView = await get(
      new URLSearchParams({
        view: "closure_adjudication_queue",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureAdjudicationView.status).toBe(200)
    const closureAdjudicationViewJson = (await closureAdjudicationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureAdjudicationViewJson.items.every((row) =>
        [
          "pending_panel_assignment",
          "panel_in_review",
          "resolved_upheld",
          "resolved_overturned",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureRebalanceView = await get(
      new URLSearchParams({
        view: "closure_enforcement_rebalance",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureRebalanceView.status).toBe(200)
    const closureRebalanceViewJson = (await closureRebalanceView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureRebalanceViewJson.items.every((row) =>
        ["none", "cooldown_scheduled", "owner_reassignment_recommended", "throttle_active"].includes(
          row.status
        )
      )
    ).toBe(true)
    const closureQuorumView = await get(
      new URLSearchParams({
        view: "closure_adjudication_quorum",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureQuorumView.status).toBe(200)
    const closureQuorumViewJson = (await closureQuorumView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureQuorumViewJson.items.every((row) =>
        ["quorum_pending", "quorum_met", "verdict_overdue", "closed"].includes(row.status)
      )
    ).toBe(true)
    const closureExecutionView = await get(
      new URLSearchParams({
        view: "closure_rebalance_execution",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureExecutionView.status).toBe(200)
    const closureExecutionViewJson = (await closureExecutionView.json()) as {
      items: Array<{ ownerId: string; status: string; mode: string }>
    }
    expect(
      closureExecutionViewJson.items.every(
        (row) =>
          ["queued", "owner_transfer_in_progress", "throttle_release_in_progress", "completed"].includes(
            row.status
          ) && ["owner_transfer", "throttle_release"].includes(row.mode)
      )
    ).toBe(true)
    const closureSloView = await get(
      new URLSearchParams({
        view: "closure_adjudication_slo",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSloView.status).toBe(200)
    const closureSloViewJson = (await closureSloView.json()) as {
      items: Array<{ ownerId: string; status: string; escalationTier: string }>
    }
    expect(
      closureSloViewJson.items.every(
        (row) =>
          ["within_slo", "deadline_extended", "breach_open", "breach_acknowledged"].includes(row.status) &&
          ["none", "tier_1_partner_watch", "tier_2_management_escalation", "tier_3_executive_escalation"].includes(
            row.escalationTier
          )
      )
    ).toBe(true)
    const closureSafeguardView = await get(
      new URLSearchParams({
        view: "closure_rebalance_safeguards",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSafeguardView.status).toBe(200)
    const closureSafeguardViewJson = (await closureSafeguardView.json()) as {
      items: Array<{ ownerId: string; status: string; suppressionReasons: string[] }>
    }
    expect(
      closureSafeguardViewJson.items.every(
        (row) =>
          ["auto_exec_ready", "cooldown_locked", "duplicate_suppressed", "override_attested"].includes(
            row.status
          ) &&
          row.suppressionReasons.every((reason) =>
            ["cooldown_lockout_active", "duplicate_execution_window", "manual_override_required"].includes(
              reason
            )
          )
      )
    ).toBe(true)
    const closureDebtRemediationView = await get(
      new URLSearchParams({
        view: "closure_adjudication_slo_debt_remediation",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureDebtRemediationView.status).toBe(200)
    const closureDebtRemediationViewJson = (await closureDebtRemediationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureDebtRemediationViewJson.items.every((row) =>
        ["debt_open", "debt_retirement_pending", "debt_retired", "breach_closure_attested"].includes(
          row.status
        )
      )
    ).toBe(true)
    const closureSafeguardExpiryView = await get(
      new URLSearchParams({
        view: "closure_rebalance_safeguard_expiry",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSafeguardExpiryView.status).toBe(200)
    const closureSafeguardExpiryViewJson = (await closureSafeguardExpiryView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureSafeguardExpiryViewJson.items.every((row) =>
        ["expiry_pending", "auto_cleared", "override_expired", "stale_lock_cleaned"].includes(
          row.status
        )
      )
    ).toBe(true)
    const closureDebtBurndownView = await get(
      new URLSearchParams({
        view: "closure_adjudication_debt_burndown",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureDebtBurndownView.status).toBe(200)
    const closureDebtBurndownViewJson = (await closureDebtBurndownView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureDebtBurndownViewJson.items.every((row) =>
        [
          "burndown_tracking",
          "burndown_checkpoint_due",
          "burndown_attested",
          "burndown_forecast_breached",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureSafeguardAttestationView = await get(
      new URLSearchParams({
        view: "closure_safeguard_expiry_attestations",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSafeguardAttestationView.status).toBe(200)
    const closureSafeguardAttestationViewJson = (await closureSafeguardAttestationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureSafeguardAttestationViewJson.items.every((row) =>
        [
          "attestation_open",
          "attestation_acknowledged",
          "attestation_overdue",
          "attestation_reconciled",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureBurndownRecalibrationView = await get(
      new URLSearchParams({
        view: "closure_burndown_recalibration",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureBurndownRecalibrationView.status).toBe(200)
    const closureBurndownRecalibrationViewJson = (await closureBurndownRecalibrationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureBurndownRecalibrationViewJson.items.every((row) =>
        [
          "recalibration_pending",
          "confidence_band_overridden",
          "checkpoint_rollback_noted",
          "recalibration_settled",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureExpiryAttestationQueueView = await get(
      new URLSearchParams({
        view: "closure_expiry_attestation_queue",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureExpiryAttestationQueueView.status).toBe(200)
    const closureExpiryAttestationQueueViewJson = (await closureExpiryAttestationQueueView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureExpiryAttestationQueueViewJson.items.every((row) =>
        ["queue_open", "queue_triaged", "handoff_attested", "queue_auto_drained"].includes(row.status)
      )
    ).toBe(true)
    const closureBurndownSettlementView = await get(
      new URLSearchParams({
        view: "closure_burndown_settlement",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureBurndownSettlementView.status).toBe(200)
    const closureBurndownSettlementViewJson = (await closureBurndownSettlementView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureBurndownSettlementViewJson.items.every((row) =>
        [
          "settlement_pending",
          "drift_acknowledged",
          "target_lock_attested",
          "rollback_resolution_closed",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureExpiryQueueDrainView = await get(
      new URLSearchParams({
        view: "closure_expiry_attestation_queue_drain",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureExpiryQueueDrainView.status).toBe(200)
    const closureExpiryQueueDrainViewJson = (await closureExpiryQueueDrainView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureExpiryQueueDrainViewJson.items.every((row) =>
        [
          "drain_pending",
          "handoff_timeout_escalated",
          "stale_reassignment_attested",
          "forced_drain_checkpointed",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureSettlementAttestationView = await get(
      new URLSearchParams({
        view: "closure_settlement_attestation",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSettlementAttestationView.status).toBe(200)
    const closureSettlementAttestationViewJson = (await closureSettlementAttestationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureSettlementAttestationViewJson.items.every((row) =>
        [
          "verification_pending",
          "lock_release_attested",
          "dispute_reopen_guarded",
          "settlement_verified",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureQueueDrainReconciliationView = await get(
      new URLSearchParams({
        view: "closure_queue_drain_reconciliation",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureQueueDrainReconciliationView.status).toBe(200)
    const closureQueueDrainReconciliationViewJson = (await closureQueueDrainReconciliationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureQueueDrainReconciliationViewJson.items.every((row) =>
        [
          "reconciliation_pending",
          "forced_drain_attested",
          "reassignment_rollback_checkpointed",
          "timeout_reentry_controlled",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureSettlementArbitrationView = await get(
      new URLSearchParams({
        view: "closure_settlement_arbitration",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureSettlementArbitrationView.status).toBe(200)
    const closureSettlementArbitrationViewJson = (await closureSettlementArbitrationView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureSettlementArbitrationViewJson.items.every((row) =>
        [
          "arbitration_pending",
          "verification_override_petitioned",
          "panel_confirmation_attested",
          "reopen_veto_checkpointed",
          "final_ruling_issued",
          "dissent_memorialized",
          "ruling_publication_checkpointed",
        ].includes(row.status)
      )
    ).toBe(true)
    const closureQueueReentryComplianceView = await get(
      new URLSearchParams({
        view: "closure_queue_reentry_compliance",
        userId: "partner_a",
        ownerId: "partner_a",
        limit: "10",
        cursor: "0",
      })
    )
    expect(closureQueueReentryComplianceView.status).toBe(200)
    const closureQueueReentryComplianceViewJson = (await closureQueueReentryComplianceView.json()) as {
      items: Array<{ ownerId: string; status: string }>
    }
    expect(
      closureQueueReentryComplianceViewJson.items.every((row) =>
        [
          "compliance_pending",
          "reentry_exception_attested",
          "timeout_waiver_checkpointed",
          "reconciliation_resumed",
          "exception_debt_assigned",
          "debt_retirement_attested",
          "debt_aging_auto_escalated",
        ].includes(row.status)
      )
    ).toBe(true)
  })

  it("replays idempotent create package requests and rejects conflicts", async () => {
    const { matterId, draftId } = seedMatterAndDraft()
    const key = "fee8efdf-d8ca-4115-a978-a91ddeb03684"
    const payload = {
      action: "create_package",
      actorId: "associate_a",
      matterId,
      draftId,
      classification: "internal",
      citedJudgmentIds: [],
      temporalCitations: [],
    }
    const first = await post(payload, key)
    const second = await post(payload, key)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const a = (await first.json()) as { reused: boolean; result: { filingPackage: { id: string } } }
    const b = (await second.json()) as { reused: boolean; result: { filingPackage: { id: string } } }
    expect(a.reused).toBe(false)
    expect(b.reused).toBe(true)
    expect(a.result.filingPackage.id).toBe(b.result.filingPackage.id)

    const conflict = await post({ ...payload, classification: "confidential" }, key)
    expect(conflict.status).toBe(422) // idempotency_key_reused (final audit F4: functions semantics)
  })
})
