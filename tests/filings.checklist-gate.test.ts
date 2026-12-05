// A-6: the legacy decide_package approval uses the same filing-checklist gate as approveDraft.
import { afterEach, describe, expect, it } from "vitest"
import { POST as FILINGS } from "@/app/api/d4/filings/route"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"
import { composeDraft } from "@/services/d4-1/drafts"
import { markDraftReadyForFiling } from "./helpers/markDraftReadyForFiling"
import { getDocumentTypes } from "@/lib/foundation-data"
import { createMemoryRepositories } from "@/platform/persistence/spineRepositories"
import { commitFilingPackageDecision, planFilingPackageDecision } from "@/services/d4-3/filingPackage"
import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"
import { getChecklistForType } from "@/functions/src/d4/checklist"

afterEach(() => resetRuntimeStoreForTests())
let n = 0
const key = () => `a6a6a6a6-0000-4000-8000-${String(++n).padStart(12, "0")}`
const TYPE = getDocumentTypes()[0]!.id

const post = (body: unknown) =>
  FILINGS(
    new Request("http://127.0.0.1/api/d4/filings", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key() },
      body: JSON.stringify(body),
    })
  )

async function packageFor(body = "Clean pleading.") {
  const store = getRuntimeStore()
  const matter = createMatter(store, {
    firmId: "firmA",
    clientId: "client_a",
    title: "t",
    courtId: "SHC",
    classification: "internal",
  })
  addMember(store, matter.id, "partner_a", "firmA")
  addMember(store, matter.id, "associate_a", "firmA")
  const draft = composeDraft(store, {
    actorId: "associate_a",
    matterId: matter.id,
    templateId: TYPE,
    title: "d",
    body,
    classification: "internal",
    preflight: {
      actorId: "associate_a",
      matterId: matter.id,
      classification: "internal",
      citedJudgmentIds: [],
      temporalCitations: [],
    },
  })
  markDraftReadyForFiling(store, draft.id)
  const res = await post({
    action: "create_package",
    actorId: "associate_a",
    matterId: matter.id,
    draftId: draft.id,
    classification: "internal",
  })
  expect(res.status).toBe(200)
  const pkg = ((await res.json()) as { result: { filingPackage: { id: string } } }).result.filingPackage
  return { store, draftId: draft.id, packageId: pkg.id }
}

const mandatoryIds = () => {
  const checklist = getChecklistForType(TYPE)
  if (!checklist.known) throw new Error("petition has a filing profile")
  return checklist.items.filter((item) => item.mandatory).map((item) => item.id).sort()
}

describe("decide_package filing checklist", () => {
  it("refuses an approval whose checklist is open and leaves the package pending", async () => {
    const { store, packageId } = await packageFor()
    const res = await post({
      action: "decide_package",
      actorId: "partner_a",
      packageId,
      decision: "approve",
      reason: "ok",
      filingProduced: {},
    })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: expect.objectContaining({
        code: "filing_checklist_incomplete",
        reason: expect.stringMatching(/^filing_incomplete: /),
        missingMandatory: expect.arrayContaining(["pleading", "vakalatnama"]),
      }),
    })
    expect(store.filingPackages.get(packageId)?.status).toBe("pending_partner_approval")
    expect(store.filingPackages.get(packageId)?.filingChecklist).toBeUndefined()
  })

  it("fails closed when the draft type is empty", async () => {
    const { store, draftId, packageId } = await packageFor()
    const draft = store.drafts.get(draftId)!
    store.drafts.set(draftId, { ...draft, templateId: "" })
    const res = await post({
      action: "decide_package",
      actorId: "partner_a",
      packageId,
      decision: "approve",
      reason: "ok",
      filingProduced: completeFilingProduced(TYPE),
    })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; reason: string } }
    expect(body.error).toMatchObject({ code: "filing_checklist_incomplete", reason: "empty_document_type" })
    expect(store.filingPackages.get(packageId)?.status).toBe("pending_partner_approval")
  })

  it("allows an approval when the checklist is closed and stores the caller's ticks", async () => {
    const { store, packageId } = await packageFor()
    const forgedAt = "1999-01-01T00:00:00.000Z"
    const produced = completeFilingProduced(TYPE, "forged-not-a-caller")!
    produced.manualTicks = produced.manualTicks?.map((tick) => ({ ...tick, at: forgedAt }))
    const res = await post({
      action: "decide_package",
      actorId: "partner_a",
      packageId,
      decision: "approve",
      reason: "ok",
      filingProduced: produced,
    })
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const json = (await res.json()) as {
      result: { filingPackage: { filingChecklist?: { ticks: { itemId: string; by: string; at: string }[] } } }
    }
    const ticks = json.result.filingPackage.filingChecklist?.ticks ?? []
    expect(ticks.map((tick) => tick.itemId).sort()).toEqual(mandatoryIds())
    for (const tick of ticks) {
      expect(tick.by).toBe("partner_a")
      expect(tick.at).not.toBe(forgedAt)
      expect(tick.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }
    expect(JSON.stringify(json.result.filingPackage.filingChecklist)).not.toContain("forged-not-a-caller")
    expect(store.filingPackages.get(packageId)?.filingChecklist?.ticks).toEqual(ticks)
  })

  it("a checklist invalidated between the pre-check and the write is refused", async () => {
    const { store, draftId, packageId } = await packageFor()
    const decision = planFilingPackageDecision(store, {
      actorId: "partner_a",
      packageId,
      decision: "approve",
      reason: "ok",
      documentTypeId: TYPE,
      filingProduced: completeFilingProduced(TYPE),
      attestedAt: "2026-12-04T11:00:00.000Z",
    })
    const draft = store.drafts.get(draftId)!
    store.drafts.set(draftId, { ...draft, templateId: "" })
    const repos = createMemoryRepositories(store)
    await expect(
      commitFilingPackageDecision(repos.filings, decision, async (id) => store.drafts.get(id) ?? null),
    ).rejects.toMatchObject({ code: "filing_checklist_incomplete", reason: "empty_document_type" })
    expect(store.filingPackages.get(packageId)?.status).toBe("pending_partner_approval")
    expect(store.filingPackages.get(packageId)?.filingChecklist).toBeUndefined()
  })

  it("a rejection is not a release and does not require the checklist", async () => {
    const { store, packageId } = await packageFor()
    const res = await post({
      action: "decide_package",
      actorId: "partner_a",
      packageId,
      decision: "reject",
      reason: "redo",
    })
    expect(res.status).toBe(200)
    expect(store.filingPackages.get(packageId)?.status).toBe("rejected")
    expect(store.filingPackages.get(packageId)?.filingChecklist).toBeUndefined()
  })
})
