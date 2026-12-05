/**
 * E2E-API-001: a filing package is created only from a Cloud Functions draft that has
 * passed gateDraft and approveDraft (filing checklist included). The Next compose spine
 * is not a second way in.
 *
 * Synthetic firm, matter and draft only. No court dispatch. Auth is firebase mode with
 * emulator ID tokens. SIKANDER_AUTH_MODE is never insecure-dev.
 *
 * On current main the happy path fails because POST /api/d4/filings create_package
 * answers "unknown draft": the approved Functions draft is not in the Next compose store.
 */
import { createHash, randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { Timestamp } from "firebase-admin/firestore"

const requireFromFunctions = createRequire(new URL("../functions/package.json", import.meta.url))
// Cloud Functions resolves its own firebase-admin. A Timestamp from the root
// package is rejected by that client's serializer.
const { Timestamp: FunctionsTimestamp } = requireFromFunctions("firebase-admin/firestore") as {
  Timestamp: typeof Timestamp
}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { POST as DRAFTS } from "@/app/api/d4/drafts/route"
import { POST as FILINGS } from "@/app/api/d4/filings/route"
import { adminDb } from "@/functions/src/admin"
import { InMemoryAuthorityStore, setAuthorityStoreForTests } from "@/functions/src/d4/authority"
import { getDocumentType, reviewChecklistOf } from "@/platform/d4/doctypes"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { resetIdempotencyForTests } from "@/platform/http/idempotency"
import * as session from "@/platform/p5/session"
import { resetProductionFirestoreForTests } from "@/platform/persistence/adminFirestore"
import { setFirestorePersistenceForTests } from "@/platform/persistence/runtimeRepositories"
import { resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"
import { viaApi } from "@/functions/test/api"
import { mintIdToken, uniq } from "@/functions/test/emu"
import { HAS_AUTH_FIRESTORE_EMULATORS, requireAuthFirestoreEmulators } from "@/tests/helpers/emulator-require"
import { getDocumentTypes } from "@/lib/foundation-data"

requireAuthFirestoreEmulators("E2E-API-001 filing gate")

const TYPE_ID = "constitutional_petition_199"
const CITED =
  "The petitioner relies on 2099 SCMR 7 for the rule that the period runs from knowledge of the order."
const UNCITED = "The petitioner asks the court to set the impugned order aside."
const AMENDED = `${CITED} The respondent is also liable for the costs of the earlier suit.`
const CLEARED_KEYS = [
  ...PROVIDER_KEY_ENV_NAMES,
  "SIKANDER_CORPUS_READER_URL",
  "SIKANDER_CORPUS_READER_CA",
  "SIKANDER_CORPUS_MAX_STALENESS_HOURS",
]

type Member = { uid: string; token: string }
type GateBody = { draftId: string; status: string; resultId: string }
type DraftBody = { draftId: string }

const createApi = viaApi<DraftBody>("createDraft")
const gateApi = viaApi<GateBody>("gateDraft")
const approveApi = viaApi<Record<string, unknown>>("approveDraft")
const saveApi = viaApi<Record<string, unknown>>("saveDraftVersion")

function clearProviderKeys(): void {
  for (const name of CLEARED_KEYS) delete process.env[name]
}

function restart(): void {
  resetRuntimeStoreForTests()
  resetIdempotencyForTests()
  session.resetSessionStateForTests()
  resetProductionFirestoreForTests()
}

function useEmulatorVerifier(on: boolean): void {
  session.setIdTokenVerifierForTests(
    on ? async (token) => (await (await import("@/functions/src/admin")).adminAuth().verifyIdToken(token, true)) as { uid: string } : null
  )
}

async function newFirm(): Promise<{ firmId: string; matterId: string; partner: Member; associate: Member }> {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({
    name: "Synthetic firm",
    plan: "internal",
    dataResidency: "PK",
    rateLimits: { general: 1000 },
  })
  const matterId = uniq("matter")
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    clientId: `synthetic-client-${matterId}`,
    title: "Synthetic appeal",
    classification: "internal",
    matterNo: null,
    stage: "pre_filing",
    status: "live",
    courtId: "SHC",
    caseNumber: null,
    caseNumberStatus: "pending",
    conflictCheckId: null,
    createdBy: null,
    createdAt: FunctionsTimestamp.now(),
  })
  const member = async (role: "partner" | "associate"): Promise<Member> => {
    const minted = await mintIdToken({ firmId, role, clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${matterId}_${minted.uid}`).set({
      firmId,
      matterId,
      userId: minted.uid,
      addedBy: null,
      classification: "internal",
      createdAt: FunctionsTimestamp.now(),
    })
    return { uid: minted.uid, token: minted.token }
  }
  return { firmId, matterId, partner: await member("partner"), associate: await member("associate") }
}

function reviewChecklist(): { item: string; evidence: string }[] {
  const type = getDocumentType(TYPE_ID)
  if (!type) throw new Error("synthetic document type missing")
  return reviewChecklistOf(type).map((item) => ({
    item,
    evidence: "Reviewed against the synthetic file by the partner.",
  }))
}

async function composeFunctionsDraft(
  firm: Awaited<ReturnType<typeof newFirm>>,
  author: Member,
  body: string
): Promise<string> {
  const created = await createApi({
    token: author.token,
    data: {
      firmId: firm.firmId,
      matterId: firm.matterId,
      documentTypeId: TYPE_ID,
      title: "Draft for review",
      body,
      classification: "internal",
    },
  } as never)
  return created.draftId
}

async function gateAndApprove(firm: Awaited<ReturnType<typeof newFirm>>, draftId: string, filingProduced?: unknown): Promise<void> {
  const gated = await gateApi({
    token: firm.associate.token,
    data: { firmId: firm.firmId, draftId, version: 1 },
  } as never)
  expect(gated.status).toBe("OK")
  await approveApi({
    token: firm.partner.token,
    data: {
      firmId: firm.firmId,
      draftId,
      version: 1,
      resultId: gated.resultId,
      reviewChecklist: reviewChecklist(),
      ...(filingProduced === undefined ? { filingProduced: completeFilingProduced(TYPE_ID) } : { filingProduced }),
    },
  } as never)
}

async function createPackage(
  actor: Member,
  firmId: string,
  matterId: string,
  draftId: string,
  extra: Record<string, unknown> = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await FILINGS(
    new Request("http://127.0.0.1/api/d4/filings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${actor.token}`,
        "X-Firm-Id": firmId,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        action: "create_package",
        actorId: actor.uid,
        matterId,
        draftId,
        classification: "internal",
        ...extra,
      }),
    })
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function decidePackage(
  actor: Member,
  firmId: string,
  packageId: string,
  decision: "approve" | "reject"
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await FILINGS(
    new Request("http://127.0.0.1/api/d4/filings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${actor.token}`,
        "X-Firm-Id": firmId,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        action: "decide_package",
        actorId: actor.uid,
        packageId,
        decision,
        reason: "Partner review of the synthetic draft.",
        filingProduced: completeFilingProduced(TYPE_ID),
      }),
    })
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

function packageOf(body: Record<string, unknown>): { id?: string; draftBodySha256?: string; status?: string; citedRefs?: string[] } {
  const result = body.result as { filingPackage?: { id?: string; draftBodySha256?: string; status?: string; citedRefs?: string[] } } | undefined
  return result?.filingPackage ?? {}
}

function codeOf(body: Record<string, unknown>): string | undefined {
  if (typeof body.code === "string") return body.code
  const error = body.error
  if (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code
  }
  return undefined
}

beforeEach(() => {
  clearProviderKeys()
  vi.stubEnv("SIKANDER_AUTH_MODE", "firebase")
  vi.stubEnv("SIKANDER_PERSISTENCE_MODE", "firestore")
  vi.stubEnv("FIREBASE_PROJECT_ID", process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT ?? "demo-sikander")
  vi.stubEnv("GCLOUD_PROJECT", process.env.GCLOUD_PROJECT ?? "demo-sikander")
  restart()
  setFirestorePersistenceForTests(adminDb())
  useEmulatorVerifier(true)
  const authority = new InMemoryAuthorityStore()
  authority.addJudgment("j_2099_scmr_7", "2099 SCMR 7", "full")
  setAuthorityStoreForTests(authority)
})

afterEach(() => {
  setAuthorityStoreForTests(null)
  useEmulatorVerifier(false)
  setFirestorePersistenceForTests(null)
  vi.unstubAllEnvs()
  clearProviderKeys()
  restart()
})

describe.runIf(HAS_AUTH_FIRESTORE_EMULATORS)("E2E-API-001 filings accept only gated, approved drafts", () => {
  it("files a draft that passed the citation gate and a complete checklist", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const pkg = (res.body.result as { filingPackage?: { id?: string; draftId?: string; status?: string } } | undefined)
      ?.filingPackage
    expect(pkg?.draftId).toBe(draftId)
    expect(pkg?.status).toBe("pending_partner_approval")
    expect(typeof pkg?.id).toBe("string")
  }, 120_000)

  it("refuses an ungated draft", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(409)
    expect(codeOf(res.body)).toBe("draft_not_approved")
  }, 120_000)

  it("refuses an approved draft whose content changed after the gate", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    const amended = `${CITED}\nThe text was amended after the gate.`
    const amendedHash = createHash("sha256").update(amended, "utf8").digest("hex")
    await adminDb().collection("draft_versions").doc(`${draftId}_1`).update({ body: amended, bodySha256: amendedHash })
    await adminDb().collection("drafts").doc(draftId).update({ currentBodySha256: amendedHash })
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(409)
    expect(codeOf(res.body)).toBe("draft_content_changed")
  }, 120_000)

  it("refuses an approved draft whose filing checklist no longer closes", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    await adminDb().collection("drafts").doc(draftId).update({
      filingChecklist: {
        documentTypeId: TYPE_ID,
        ready: true,
        reason: null,
        missingMandatory: [],
        ticks: [],
      },
    })
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(422)
    expect(codeOf(res.body)).toBe("filing_checklist_incomplete")
  }, 120_000)

  it("refuses a Next compose draft that never passed the gate and approval", async () => {
    const firm = await newFirm()
    const templateId = getDocumentTypes()[0]?.id
    if (!templateId) throw new Error("template seed missing")
    const composed = await DRAFTS(
      new Request("http://127.0.0.1/api/d4/drafts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${firm.associate.token}`,
          "X-Firm-Id": firm.firmId,
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify({
          action: "compose",
          actorId: firm.associate.uid,
          matterId: firm.matterId,
          templateId,
          title: "Next spine draft",
          body: UNCITED,
          classification: "internal",
        }),
      })
    )
    const composedBody = (await composed.json()) as { result?: { draft?: { id?: string } }; error?: string }
    expect(composed.status, JSON.stringify(composedBody)).toBe(200)
    const draftId = composedBody.result?.draft?.id
    expect(typeof draftId).toBe("string")
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId as string)
    expect(res.status, JSON.stringify(res.body)).toBe(422)
    expect(codeOf(res.body)).toBe("draft_not_canonical")
  }, 120_000)

  it("refuses an approved draft whose gate is not a pass and has no override", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    await adminDb().collection("draft_gate_results").doc(`${draftId}_1`).update({ status: "NOT_ASSESSED" })
    await adminDb().collection("drafts").doc(draftId).update({ "gateResult.status": "NOT_ASSESSED" })
    const res = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(422)
    expect(codeOf(res.body)).toBe("citation_gate_required")
  }, 120_000)

  it("re-reads Firestore on every create, so a warm process cannot file an ungated later version", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    const before = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(before.status).toBe(409)
    await gateAndApprove(firm, draftId)
    const created = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    const packageId = packageOf(created.body).id
    expect(typeof packageId).toBe("string")
    const rejected = await decidePackage(firm.partner, firm.firmId, packageId as string, "reject")
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200)
    const afterReject = (await adminDb().collection("drafts").doc(draftId).get()).data() ?? {}
    expect(afterReject.locked).toBe(true)
    expect(afterReject.status).toBe("approved")
    await adminDb().collection("drafts").doc(draftId).update({ locked: false })
    await saveApi({
      token: firm.associate.token,
      data: { firmId: firm.firmId, draftId, baseVersion: 1, title: "Draft for review", body: AMENDED },
    } as never)
    const again = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(again.status, JSON.stringify(again.body)).toBe(409)
    expect(["draft_not_approved", "draft_content_changed"]).toContain(codeOf(again.body))
    expect(packageOf(again.body).draftBodySha256).not.toBe(createHash("sha256").update(CITED, "utf8").digest("hex"))
    resetRuntimeStoreForTests()
    const cold = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(cold.status, JSON.stringify(cold.body)).toBe(409)
  }, 120_000)

  it("refuses create after delete, un-approval and a content change, and does not cache a non-member refusal", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    const outsider = await mintIdToken({ firmId: firm.firmId, role: "associate", clearanceLevel: "privileged-restricted" })
    const hidden = await createPackage({ uid: outsider.uid, token: outsider.token }, firm.firmId, firm.matterId, draftId)
    const missing = await createPackage(firm.associate, firm.firmId, firm.matterId, `missing-${draftId}`)
    expect(hidden.status).toBe(missing.status)
    expect(hidden.body.error).toBe(missing.body.error)
    expect(codeOf(hidden.body)).toBe(codeOf(missing.body))
    await gateAndApprove(firm, draftId)
    const filed = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId, {
      citedJudgmentIds: ["j-not-in-the-draft"],
    })
    expect(filed.status, JSON.stringify(filed.body)).toBe(200)
    const hash = createHash("sha256").update(CITED, "utf8").digest("hex")
    expect(packageOf(filed.body).draftBodySha256).toBe(hash)
    expect(packageOf(filed.body).citedRefs ?? []).not.toContain("j-not-in-the-draft")

    const changedHash = createHash("sha256").update(AMENDED, "utf8").digest("hex")
    await adminDb().collection("draft_versions").doc(`${draftId}_1`).update({ body: AMENDED, bodySha256: changedHash })
    await adminDb().collection("drafts").doc(draftId).update({ currentBodySha256: changedHash, title: "Draft for review" })
    const changed = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(changed.status).toBe(409)
    expect(codeOf(changed.body)).toBe("draft_content_changed")
    await adminDb().collection("draft_versions").doc(`${draftId}_1`).update({ body: CITED, bodySha256: hash })
    await adminDb().collection("drafts").doc(draftId).update({ currentBodySha256: hash })

    await adminDb().collection("drafts").doc(draftId).update({ status: "draft", locked: false, approvedBy: null, approvedVersion: null })
    const unapproved = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(unapproved.status).toBe(409)
    expect(codeOf(unapproved.body)).toBe("draft_not_approved")
    await adminDb().collection("drafts").doc(draftId).update({
      status: "approved",
      locked: true,
      approvedBy: firm.partner.uid,
      approvedVersion: 1,
    })

    await adminDb().collection("drafts").doc(draftId).delete()
    const gone = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(gone.status).toBe(missing.status)
    expect(gone.body.error).toBe(missing.body.error)
  }, 120_000)

  it("approves a good package on a cold process and refuses a deleted or changed draft", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    const created = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    const packageId = packageOf(created.body).id as string
    resetRuntimeStoreForTests()
    const approved = await decidePackage(firm.partner, firm.firmId, packageId, "approve")
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(packageOf(approved.body).status).toBe("approved")

    const otherId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, otherId)
    const second = await createPackage(firm.associate, firm.firmId, firm.matterId, otherId)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    const secondId = packageOf(second.body).id as string
    const changedHash = createHash("sha256").update(AMENDED, "utf8").digest("hex")
    await adminDb().collection("draft_versions").doc(`${otherId}_1`).update({ body: AMENDED, bodySha256: changedHash })
    await adminDb().collection("drafts").doc(otherId).update({ currentBodySha256: changedHash })
    const stale = await decidePackage(firm.partner, firm.firmId, secondId, "approve")
    expect(stale.status).toBe(409)
    expect(codeOf(stale.body)).toBe("draft_content_changed")

    const thirdId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, thirdId)
    const third = await createPackage(firm.associate, firm.firmId, firm.matterId, thirdId)
    const thirdPackage = packageOf(third.body).id as string
    await adminDb().collection("drafts").doc(thirdId).delete()
    const deleted = await decidePackage(firm.partner, firm.firmId, thirdPackage, "approve")
    expect(deleted.status).not.toBe(200)
    expect(codeOf(deleted.body)).toBe("draft_not_canonical")
  }, 180_000)

  it("allows one live package per draft version when twenty creates race", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    const results = await Promise.all(
      Array.from({ length: 20 }, () => createPackage(firm.associate, firm.firmId, firm.matterId, draftId))
    )
    const won = results.filter((res) => res.status === 200)
    expect(won).toHaveLength(1)
    const refused = results.filter((res) => res.status !== 200)
    expect(refused).toHaveLength(19)
    for (const res of refused) expect(codeOf(res.body)).toBe("package_already_open")
    const stored = await adminDb().collection("filing_packages").where("draftId", "==", draftId).get()
    const live = stored.docs.filter((doc) => {
      const status = doc.data().status
      return status === "pending_partner_approval" || status === "approved"
    })
    expect(live).toHaveLength(1)
  }, 180_000)

  it("releases the slot when a package is rejected after its draft was deleted", async () => {
    const firm = await newFirm()
    const draftId = await composeFunctionsDraft(firm, firm.associate, CITED)
    await gateAndApprove(firm, draftId)
    const created = await createPackage(firm.associate, firm.firmId, firm.matterId, draftId)
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    const packageId = packageOf(created.body).id as string
    await adminDb().collection("drafts").doc(draftId).delete()
    const rejected = await decidePackage(firm.partner, firm.firmId, packageId, "reject")
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200)
    expect(packageOf(rejected.body).status).toBe("rejected")
    const slot = await adminDb().collection("filing_draft_slots").doc(`${draftId}_1`).get()
    expect(slot.exists).toBe(false)
  }, 120_000)
})
