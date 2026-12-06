import { createHash, randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { POST as FILINGS } from "@/app/api/d4/filings/route"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { resetIdempotencyForTests } from "@/platform/http/idempotency"
import * as session from "@/platform/p5/session"
import { resetProductionFirestoreForTests } from "@/platform/persistence/adminFirestore"
import { setFirestorePersistenceForTests } from "@/platform/persistence/runtimeRepositories"
import { resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { adminAuth, adminDb } from "../src/admin"
import { InMemoryAuthorityStore, setAuthorityStoreForTests } from "../src/d4/authority"
import { getDocumentType, reviewChecklistOf } from "../src/d4/doctypes"
import { filingReleaseSeam } from "../src/d4/gateOps"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { completeFilingProduced } from "./filingChecklistFixture"
import { EMULATORS, mintIdToken, uniq } from "./emu"

/**
 * R2-02 / L2-M-02 and F320. approveDraft refuses every editor in the version lineage.
 * create_package re-reads that lineage and the approver's current standing.
 * Synthetic fixtures only. Auth mode is firebase. Provider keys are cleared.
 */

const TYPE = "constitutional_petition_199"
const TITLE = "Petition against the impugned order"
const CITED = "The petitioner relies on 2099 SCMR 7 for the rule that the period runs from knowledge of the order."
const EXTRA = `${CITED}\nThe petitioner also seeks the costs of the earlier application.`
const THIRD = `${CITED}\nThe petitioner seeks a declaration in addition to the costs of the application.`
const CLEARED_KEYS = [
  ...PROVIDER_KEY_ENV_NAMES,
  "SIKANDER_CORPUS_READER_URL",
  "SIKANDER_CORPUS_READER_CA",
  "SIKANDER_CORPUS_MAX_STALENESS_HOURS",
]

type Member = { uid: string; token: string }
type DraftBody = { draftId: string; currentBodySha256: string }
type GateBody = { draftId: string; status: string; resultId: string; bodySha256: string }
type Approved = {
  draft: {
    draftId?: string
    status?: string
    locked?: boolean
    approvedBy?: string
    approvalAuthorId?: string
    approvalContributorIds?: string[]
    approvedBodySha256?: string
  }
}

const UNVERIFIED_BODY = "The petitioner relies on PLD 2099 SC 202 for the rule."
const UNVERIFIED_EDIT = `${UNVERIFIED_BODY}\nThe petitioner also seeks the costs of the earlier application.`
const OVERRIDE_REASON = "The citation is absent from the synthetic store; the partner accepts that risk on the record."

const createApi = viaApi<DraftBody>("createDraft")
const saveApi = viaApi<{ saved: boolean }>("saveDraftVersion")
const restoreApi = viaApi<{ saved: boolean }>("restoreDraftVersion")
const gateApi = viaApi<GateBody>("gateDraft")
const overrideApi = viaApi<{ override: { overrideId: string; by: string } }>("overrideGate")
const approveApi = viaApi<Approved>("approveDraft")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

function clearProviderKeys(): void {
  for (const name of CLEARED_KEYS) delete process.env[name]
}

function reviewChecklist(): { item: string; evidence: string }[] {
  const type = getDocumentType(TYPE)
  if (!type) throw new Error("synthetic document type missing")
  return reviewChecklistOf(type).map((item, index) => ({
    item,
    evidence: `Reviewed against the synthetic file by the partner, point ${index + 1}.`,
  }))
}

function expectErr(err: ApiError, status: number, code: string): void {
  expect({ status: err.status, code: err.code }).toEqual({ status, code })
}

async function addMember(firmId: string, matterId: string, uid: string): Promise<void> {
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
    firmId,
    matterId,
    userId: uid,
    addedBy: null,
    classification: "internal",
    createdAt: Timestamp.now(),
  })
}

async function newFirm(): Promise<{ firmId: string; matterId: string; author: Member; approver: Member; editor: Member }> {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({
    name: "Synthetic firm",
    plan: "internal",
    dataResidency: "PK",
    rateLimits: { general: 1000 },
    mfaEnforcedRoles: [],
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
    createdAt: Timestamp.now(),
  })
  const member = async (role: "partner" | "associate", clearanceLevel = "privileged-restricted"): Promise<Member> => {
    const minted = await mintIdToken(claims(firmId, role, clearanceLevel))
    await addMember(firmId, matterId, minted.uid)
    return { uid: minted.uid, token: minted.token }
  }
  return {
    firmId,
    matterId,
    author: await member("partner"),
    approver: await member("partner"),
    editor: await member("partner"),
  }
}

async function createDraft(firm: { firmId: string; matterId: string }, actor: Member, body = CITED): Promise<DraftBody> {
  return createApi({
    token: actor.token,
    data: {
      firmId: firm.firmId,
      matterId: firm.matterId,
      documentTypeId: TYPE,
      title: TITLE,
      body,
      classification: "internal",
    },
  } as never)
}

async function gateDraft(firm: { firmId: string }, actor: Member, draftId: string, version: number): Promise<GateBody> {
  return gateApi({
    token: actor.token,
    data: { firmId: firm.firmId, draftId, version },
  } as never)
}

async function extraPartner(firm: { firmId: string; matterId: string }): Promise<Member> {
  const minted = await mintIdToken(claims(firm.firmId, "partner"))
  await addMember(firm.firmId, firm.matterId, minted.uid)
  return { uid: minted.uid, token: minted.token }
}

async function saveVersion(firm: { firmId: string }, actor: Member, draftId: string, baseVersion: number, body: string): Promise<void> {
  await saveApi({
    token: actor.token,
    data: { firmId: firm.firmId, draftId, baseVersion, title: TITLE, body },
  } as never)
}

async function restoreVersion(firm: { firmId: string }, actor: Member, draftId: string, baseVersion: number, fromVersion: number): Promise<void> {
  const saved = await restoreApi({
    token: actor.token,
    data: { firmId: firm.firmId, draftId, baseVersion, fromVersion },
  } as never)
  expect(saved.saved).toBe(true)
}

async function approveDraft(
  firm: { firmId: string },
  actor: Member,
  draftId: string,
  version: number,
  resultId: string,
  extra: Record<string, unknown> = {}
): Promise<Approved> {
  return approveApi({
    token: actor.token,
    data: {
      firmId: firm.firmId,
      draftId,
      version,
      resultId,
      reviewChecklist: reviewChecklist(),
      filingProduced: completeFilingProduced(TYPE),
      ...extra,
    },
  } as never)
}

async function overrideGate(
  firm: { firmId: string },
  actor: Member,
  draftId: string,
  version: number,
  resultId: string
): Promise<{ override: { overrideId: string; by: string } }> {
  return overrideApi({
    token: actor.token,
    data: { firmId: firm.firmId, draftId, version, resultId, reason: OVERRIDE_REASON },
  } as never)
}

function restart(): void {
  resetRuntimeStoreForTests()
  resetIdempotencyForTests()
  session.resetSessionStateForTests()
  resetProductionFirestoreForTests()
}

function useEmulatorVerifier(on: boolean): void {
  session.setIdTokenVerifierForTests(
    on ? async (token) => (await adminAuth().verifyIdToken(token, true)) as { uid: string } : null
  )
}

async function createPackage(
  actor: Member,
  firmId: string,
  matterId: string,
  draftId: string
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
        citedJudgmentIds: [],
        temporalCitations: [],
        approvedBySomeoneElse: true,
      }),
    })
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function decidePackage(
  actor: Member,
  firmId: string,
  packageId: string,
  decision: "approve" | "reject" = "approve"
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
        reason: "Partner review of the synthetic package.",
        filingProduced: completeFilingProduced(TYPE),
      }),
    })
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

function packageIdOf(body: Record<string, unknown>): string {
  const result = body.result as { filingPackage?: { id?: string } } | undefined
  return result?.filingPackage?.id ?? ""
}

function codeOf(body: Record<string, unknown>): string | undefined {
  if (typeof body.code === "string") return body.code
  const error = body.error
  if (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code
  }
  return undefined
}

let authority: InMemoryAuthorityStore

beforeEach(() => {
  clearProviderKeys()
  vi.stubEnv("SIKANDER_AUTH_MODE", "firebase")
  vi.stubEnv("SIKANDER_PERSISTENCE_MODE", "firestore")
  vi.stubEnv("FIREBASE_PROJECT_ID", process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT ?? "demo-sikander")
  vi.stubEnv("GCLOUD_PROJECT", process.env.GCLOUD_PROJECT ?? process.env.FIREBASE_PROJECT_ID ?? "demo-sikander")
  restart()
  setFirestorePersistenceForTests(adminDb())
  useEmulatorVerifier(true)
  authority = new InMemoryAuthorityStore()
  authority.addJudgment("j_2099_scmr_7", "2099 SCMR 7", "full")
  setAuthorityStoreForTests(authority)
})

afterEach(() => {
  delete filingReleaseSeam.beforeTransaction
  setAuthorityStoreForTests(null)
  useEmulatorVerifier(false)
  setFirestorePersistenceForTests(null)
  vi.unstubAllEnvs()
  clearProviderKeys()
  restart()
})

describe.skipIf(!EMULATORS)("approveDraft dual control (R2-02)", () => {
  it("refuses the author and records nothing", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    expect(gated.status).toBe("OK")
    const err = await apiErrorOf(approveDraft(firm, firm.author, draft.draftId, 1, gated.resultId))
    expectErr(err, 403, "independent_approver_required")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "draft", locked: false })
    expect(stored).not.toHaveProperty("approvedBy")
    expect(stored).not.toHaveProperty("approvalAuthorId")
  })

  it("refuses the last editor when that partner is not the author", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveApi({
      token: firm.editor.token,
      data: { firmId: firm.firmId, draftId: draft.draftId, baseVersion: 1, title: TITLE, body: EXTRA },
    } as never)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 2)
    expect(gated.status).toBe("OK")
    const err = await apiErrorOf(approveDraft(firm, firm.editor, draft.draftId, 2, gated.resultId))
    expectErr(err, 403, "independent_approver_required")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "draft", locked: false, currentVersion: 2 })
    expect(stored).not.toHaveProperty("approvedBy")
  })

  it("lets a different active partner approve and records both ids", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    const approved = await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    expect(approved.draft).toMatchObject({
      status: "approved",
      locked: true,
      approvedBy: firm.approver.uid,
      approvalAuthorId: firm.author.uid,
      approvalContributorIds: [firm.author.uid],
      approvedBodySha256: sha(CITED),
    })
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({
      approvedBy: firm.approver.uid,
      approvalAuthorId: firm.author.uid,
      approvalContributorIds: [firm.author.uid],
      approvedBodySha256: sha(CITED),
    })
  })

  it("refuses a partner who is not cleared for the matter label, and an inactive partner", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    const uncleared = await mintIdToken(claims(firm.firmId, "partner", "public"))
    await addMember(firm.firmId, firm.matterId, uncleared.uid)
    const low = await apiErrorOf(approveDraft(firm, uncleared, draft.draftId, 1, gated.resultId))
    expectErr(low, 403, "clearance")

    await adminDb().collection("users").doc(firm.approver.uid).update({ active: false })
    const inactive = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(inactive, 403, "inactive_user")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "draft", locked: false })
    expect(stored).not.toHaveProperty("approvedBy")
  })

  it("refuses a partner deactivated after the gate re-run starts", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    filingReleaseSeam.beforeTransaction = async () => {
      await adminDb().collection("users").doc(firm.approver.uid).update({ active: false })
    }
    const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(err, 403, "inactive_user")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "draft", locked: false })
    expect(stored).not.toHaveProperty("approvedBy")
  })

  it("refuses the author when a different partner wrote the last version", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, firm.editor, draft.draftId, 1, EXTRA)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 2)
    const err = await apiErrorOf(approveDraft(firm, firm.author, draft.draftId, 2, gated.resultId))
    expectErr(err, 403, "independent_approver_required")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).not.toHaveProperty("approvedBy")
  })

  it("refuses an earlier editor of the lineage, and records every contributor when another partner approves", async () => {
    const firm = await newFirm()
    const earlier = await extraPartner(firm)
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, earlier, draft.draftId, 1, EXTRA)
    await saveVersion(firm, firm.editor, draft.draftId, 2, THIRD)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 3)
    expect(gated.status).toBe("OK")
    const earlierErr = await apiErrorOf(approveDraft(firm, earlier, draft.draftId, 3, gated.resultId))
    expectErr(earlierErr, 403, "independent_approver_required")
    const approved = await approveDraft(firm, firm.approver, draft.draftId, 3, gated.resultId)
    expect(approved.draft.approvalContributorIds).toEqual([firm.author.uid, earlier.uid, firm.editor.uid].sort())
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "approved", approvedBy: firm.approver.uid })
  })

  it("refuses the editor of a restored version", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, firm.editor, draft.draftId, 1, EXTRA)
    await saveVersion(firm, firm.author, draft.draftId, 2, THIRD)
    await restoreVersion(firm, firm.author, draft.draftId, 3, 2)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 4)
    expect(gated.status).toBe("OK")
    const err = await apiErrorOf(approveDraft(firm, firm.editor, draft.draftId, 4, gated.resultId))
    expectErr(err, 403, "independent_approver_required")
    const approved = await approveDraft(firm, firm.approver, draft.draftId, 4, gated.resultId)
    expect(approved.draft.approvalContributorIds).toEqual([firm.author.uid, firm.editor.uid].sort())
  })

  it("re-checks lineage inside the transaction after an earlier version's editor changes", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, firm.editor, draft.draftId, 1, EXTRA)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 2)
    filingReleaseSeam.beforeTransaction = async () => {
      await adminDb().collection("draft_versions").doc(`${draft.draftId}_1`).update({ createdBy: firm.approver.uid })
    }
    const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 2, gated.resultId))
    expectErr(err, 403, "independent_approver_required")
    const stored = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(stored).toMatchObject({ status: "draft", locked: false })
    expect(stored).not.toHaveProperty("approvedBy")
  })

  it("re-checks the approver's role inside the transaction", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    filingReleaseSeam.beforeTransaction = async () => {
      await adminDb().collection("users").doc(firm.approver.uid).update({ role: "associate" })
    }
    const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(err, 403, "role_not_permitted")
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()).not.toHaveProperty("approvedBy")
  })

  it("re-checks the approver's clearance inside the transaction", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    filingReleaseSeam.beforeTransaction = async () => {
      await adminDb().collection("users").doc(firm.approver.uid).update({ clearanceLevel: "public" })
    }
    const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(err, 403, "clearance")
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()).not.toHaveProperty("approvedBy")
  })

  it("re-checks the matter label inside the transaction against the approver's user document", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await adminDb().collection("users").doc(firm.approver.uid).update({ clearanceLevel: "confidential" })
    filingReleaseSeam.beforeTransaction = async () => {
      await adminDb().collection("matters").doc(firm.matterId).update({ classification: "privileged" })
    }
    const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(err, 403, "clearance")
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()).not.toHaveProperty("approvedBy")
  })
})

describe.skipIf(!EMULATORS)("filing package dual control (R2-02)", () => {
  it("refuses a package whose stored approval is the author's", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await adminDb().collection("drafts").doc(draft.draftId).update({
      approvedBy: firm.author.uid,
      approvalAuthorId: firm.author.uid,
    })
    const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res.body)).toBe("independent_approver_required")
  })

  it("refuses a package when the body hash changes after approval", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    const amendedHash = sha(EXTRA)
    await adminDb().collection("draft_versions").doc(`${draft.draftId}_1`).update({ body: EXTRA, bodySha256: amendedHash })
    await adminDb().collection("drafts").doc(draft.draftId).update({ currentBodySha256: amendedHash })
    await adminDb().collection("draft_gate_results").doc(`${draft.draftId}_1`).update({ bodySha256: amendedHash })
    const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(409)
    expect(codeOf(res.body)).toBe("draft_content_changed")
  })

  it("files when the approver is still an active cleared member", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
  })

  it("refuses a package whose approver is an earlier editor, not the last one", async () => {
    const firm = await newFirm()
    const earlier = await extraPartner(firm)
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, earlier, draft.draftId, 1, EXTRA)
    await saveVersion(firm, firm.editor, draft.draftId, 2, THIRD)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 3)
    await approveDraft(firm, firm.approver, draft.draftId, 3, gated.resultId)
    await adminDb().collection("drafts").doc(draft.draftId).update({ approvedBy: earlier.uid })
    const res = await createPackage(firm.approver, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res.body)).toBe("independent_approver_required")
  })

  it("refuses a package whose approver wrote the restored version", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, firm.editor, draft.draftId, 1, EXTRA)
    await saveVersion(firm, firm.author, draft.draftId, 2, THIRD)
    await restoreVersion(firm, firm.author, draft.draftId, 3, 2)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 4)
    await approveDraft(firm, firm.approver, draft.draftId, 4, gated.resultId)
    await adminDb().collection("drafts").doc(draft.draftId).update({ approvedBy: firm.editor.uid })
    const res = await createPackage(firm.approver, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res.body)).toBe("independent_approver_required")
  })

  it("refuses a package when the recomputed lineage names the approver and the stored list does not", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await adminDb().collection("draft_versions").doc(`${draft.draftId}_1`).update({ createdBy: firm.approver.uid })
    await adminDb().collection("drafts").doc(draft.draftId).update({ approvalContributorIds: [firm.author.uid] })
    const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res.body)).toBe("independent_approver_required")
  })

  it("refuses a package when the stored contributor list names the approver and the versions do not", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await adminDb().collection("drafts").doc(draft.draftId).update({
      approvalContributorIds: [firm.author.uid, firm.approver.uid],
    })
    const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res.body)).toBe("independent_approver_required")
  })

  it("refuses a package when the approver was deactivated, demoted, removed or is no longer cleared", async () => {
    const cases: Array<{ name: string; code: string; mutate: (firm: Awaited<ReturnType<typeof newFirm>>) => Promise<void> }> = [
      {
        name: "deactivated",
        code: "inactive_user",
        mutate: async (firm) => {
          await adminDb().collection("users").doc(firm.approver.uid).update({ active: false })
        },
      },
      {
        name: "demoted",
        code: "role_not_permitted",
        mutate: async (firm) => {
          await adminDb().collection("users").doc(firm.approver.uid).update({ role: "associate" })
        },
      },
      {
        name: "removed",
        code: "not_member",
        mutate: async (firm) => {
          await adminDb().collection("matter_members").doc(`${firm.matterId}_${firm.approver.uid}`).delete()
        },
      },
      {
        name: "uncleared",
        code: "clearance",
        mutate: async (firm) => {
          await adminDb().collection("users").doc(firm.approver.uid).update({ clearanceLevel: "public" })
        },
      },
    ]
    for (const item of cases) {
      const firm = await newFirm()
      const draft = await createDraft(firm, firm.author)
      const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
      await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
      await item.mutate(firm)
      const res = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
      expect(res.status, `${item.name} ${JSON.stringify(res.body)}`).toBe(403)
      expect(codeOf(res.body), item.name).toBe(item.code)
    }
  })
})

describe.skipIf(!EMULATORS)("gate override independence (B3-03)", () => {
  async function unverifiedDraft(firm: Awaited<ReturnType<typeof newFirm>>, body = UNVERIFIED_BODY) {
    const draft = await createDraft(firm, firm.author, body)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    expect(gated.status).not.toBe("OK")
    return { draft, gated }
  }

  it("refuses an override by the author and by an editor, and records one by an independent partner", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    expectErr(await apiErrorOf(overrideGate(firm, firm.author, draft.draftId, 1, gated.resultId)), 403, "independent_approver_required")
    expect((await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).get()).exists).toBe(false)

    const earlier = await extraPartner(firm)
    await saveVersion(firm, earlier, draft.draftId, 1, UNVERIFIED_EDIT)
    const edited = await gateDraft(firm, firm.author, draft.draftId, 2)
    expectErr(await apiErrorOf(overrideGate(firm, earlier, draft.draftId, 2, edited.resultId)), 403, "independent_approver_required")
    await saveVersion(firm, firm.editor, draft.draftId, 2, `${UNVERIFIED_EDIT}\nA further paragraph.`)
    const last = await gateDraft(firm, firm.author, draft.draftId, 3)
    expectErr(await apiErrorOf(overrideGate(firm, earlier, draft.draftId, 3, last.resultId)), 403, "independent_approver_required")
    expectErr(await apiErrorOf(overrideGate(firm, firm.author, draft.draftId, 3, last.resultId)), 403, "independent_approver_required")
    const recorded = await overrideGate(firm, firm.approver, draft.draftId, 3, last.resultId)
    expect(recorded.override.by).toBe(firm.approver.uid)
    expect(recorded.override.overrideId).toMatch(/^[0-9a-f-]{36}$/)
    const stored = (await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_3`).get()).data()
    expect(stored?.overrideId).toBe(recorded.override.overrideId)
    expect(stored?.invalidatedAt).toBeUndefined()
  })

  it("refuses an override when the recorder is deactivated, demoted or uncleared inside the transaction", async () => {
    const cases = [
      {
        code: "inactive_user",
        mutate: async (uid: string) => {
          await adminDb().collection("users").doc(uid).update({ active: false })
        },
      },
      {
        code: "role_not_permitted",
        mutate: async (uid: string) => {
          await adminDb().collection("users").doc(uid).update({ role: "associate" })
        },
      },
      {
        code: "clearance",
        mutate: async (uid: string) => {
          await adminDb().collection("users").doc(uid).update({ clearanceLevel: "public" })
        },
      },
    ]
    for (const item of cases) {
      const firm = await newFirm()
      const { draft, gated } = await unverifiedDraft(firm)
      filingReleaseSeam.beforeTransaction = async () => {
        await item.mutate(firm.approver.uid)
      }
      expectErr(await apiErrorOf(overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)), 403, item.code)
      expect((await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).get()).exists).toBe(false)
      delete filingReleaseSeam.beforeTransaction
    }
  })

  it("refuses approval over an active override unless the acknowledgement is that override's id", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    const recorded = await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    const id = recorded.override.overrideId
    const docId = `${draft.draftId}_1`
    const refusals: Array<Record<string, unknown> | undefined> = [
      undefined,
      { acknowledgedOverrideId: "" },
      { acknowledgedOverrideId: docId },
      { acknowledgedOverrideId: id.slice(0, id.length - 1) },
      { acknowledgedOverrideId: `${id}0` },
      { acknowledgedOverrideId: ` ${id.slice(0, 8)} ` },
    ]
    for (const extra of refusals) {
      const err = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, extra))
      expectErr(err, 409, "override_acknowledgement_required")
    }
    expectErr(
      await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, { acknowledgedOverrideId: 1 })),
      400,
      "invalid_override_acknowledgement"
    )
    const row = (await adminDb().collection("drafts").doc(draft.draftId).get()).data()
    expect(row?.locked).not.toBe(true)
    expect(row?.acknowledgedOverrideId).toBeUndefined()

    const approved = await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, {
      acknowledgedOverrideId: ` ${id} `,
    })
    expect(approved.draft.status).toBe("approved")
    expect(approved.draft.locked).toBe(true)
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()?.acknowledgedOverrideId).toBe(id)
  })

  it("still requires the acknowledgement when a later gate run is clean", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    const recorded = await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    authority.addJudgment("j_202", "PLD 2099 SC 202", "full")
    const missing = await apiErrorOf(approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId))
    expectErr(missing, 409, "override_acknowledgement_required")
    const approved = await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, {
      acknowledgedOverrideId: recorded.override.overrideId,
    })
    expect(approved.draft.locked).toBe(true)
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()?.acknowledgedOverrideId).toBe(
      recorded.override.overrideId
    )
  })

  it("marks the override invalidated on a later edit, and a same-text save leaves it", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    const storedVersion = (await adminDb().collection("draft_versions").doc(`${draft.draftId}_1`).get()).data()
    const same = await saveApi({
      token: firm.editor.token,
      data: {
        firmId: firm.firmId,
        draftId: draft.draftId,
        baseVersion: 1,
        title: storedVersion?.title,
        body: storedVersion?.body,
      },
    } as never)
    expect(same.saved).toBe(false)
    const kept = (await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).get()).data()
    expect(kept?.invalidatedAt).toBeUndefined()

    await saveVersion(firm, firm.editor, draft.draftId, 1, UNVERIFIED_EDIT)
    const dead = (await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).get()).data()
    expect(dead?.invalidatedAt).toBeInstanceOf(Timestamp)
    expect(dead?.invalidatedByVersion).toBe(2)
    expect(dead?.reason).toBe(OVERRIDE_REASON)
  })

  it("refuses approval when the override on this version was invalidated, even if the id is named", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    const recorded = await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).update({ invalidatedAt: Timestamp.now() })
    const err = await apiErrorOf(
      approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, { acknowledgedOverrideId: recorded.override.overrideId })
    )
    expectErr(err, 409, "gate_blocked")
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()?.locked).not.toBe(true)
  })

  it("accepts a legacy override that has no override id when the approval names the document id", async () => {
    const firm = await newFirm()
    const { draft, gated } = await unverifiedDraft(firm)
    await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await adminDb().collection("draft_gate_overrides").doc(`${draft.draftId}_1`).update({ overrideId: "" })
    const docId = `${draft.draftId}_1`
    const wrong = await apiErrorOf(
      approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, { acknowledgedOverrideId: "11111111-1111-1111-1111-111111111111" })
    )
    expectErr(wrong, 409, "override_acknowledgement_required")
    const approved = await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, { acknowledgedOverrideId: docId })
    expect(approved.draft.locked).toBe(true)
    expect((await adminDb().collection("drafts").doc(draft.draftId).get()).data()?.acknowledgedOverrideId).toBe(docId)
  })

  it("re-checks the override on create_package", async () => {
    const firm = await newFirm()
    const recorder = await extraPartner(firm)
    const { draft, gated } = await unverifiedDraft(firm)
    const recorded = await overrideGate(firm, recorder, draft.draftId, 1, gated.resultId)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, {
      acknowledgedOverrideId: recorded.override.overrideId,
    })
    const filed = await createPackage(firm.editor, firm.firmId, firm.matterId, draft.draftId)
    expect(filed.status, JSON.stringify(filed.body)).toBe(200)

    const again = await newFirm()
    const againRecorder = await extraPartner(again)
    const second = await unverifiedDraft(again)
    const secondOverride = await overrideGate(again, againRecorder, second.draft.draftId, 1, second.gated.resultId)
    await approveDraft(again, again.approver, second.draft.draftId, 1, second.gated.resultId, {
      acknowledgedOverrideId: secondOverride.override.overrideId,
    })
    await adminDb().collection("drafts").doc(second.draft.draftId).update({ acknowledgedOverrideId: "" })
    const stripped = await createPackage(again.editor, again.firmId, again.matterId, second.draft.draftId)
    expect(stripped.status, JSON.stringify(stripped.body)).toBe(409)
    expect(codeOf(stripped.body)).toBe("override_acknowledgement_required")

    const lineage = await newFirm()
    const lineageRecorder = await extraPartner(lineage)
    const third = await unverifiedDraft(lineage)
    await saveVersion(lineage, lineage.editor, third.draft.draftId, 1, UNVERIFIED_EDIT)
    const thirdGate = await gateDraft(lineage, lineage.author, third.draft.draftId, 2)
    const thirdOverride = await overrideGate(lineage, lineageRecorder, third.draft.draftId, 2, thirdGate.resultId)
    await approveDraft(lineage, lineage.approver, third.draft.draftId, 2, thirdGate.resultId, {
      acknowledgedOverrideId: thirdOverride.override.overrideId,
    })
    await adminDb().collection("draft_gate_overrides").doc(`${third.draft.draftId}_2`).update({ by: lineage.author.uid })
    const authorRecorder = await createPackage(lineage.editor, lineage.firmId, lineage.matterId, third.draft.draftId)
    expect(authorRecorder.status).toBe(403)
    expect(codeOf(authorRecorder.body)).toBe("independent_approver_required")
    await adminDb().collection("draft_gate_overrides").doc(`${third.draft.draftId}_2`).update({ by: lineage.editor.uid })
    const editorRecorder = await createPackage(lineage.approver, lineage.firmId, lineage.matterId, third.draft.draftId)
    expect(editorRecorder.status).toBe(403)
    expect(codeOf(editorRecorder.body)).toBe("independent_approver_required")

    const standing: Array<{ code: string; mutate: (uid: string, matterId: string) => Promise<void> }> = [
      {
        code: "inactive_user",
        mutate: async (uid) => {
          await adminDb().collection("users").doc(uid).update({ active: false })
        },
      },
      {
        code: "role_not_permitted",
        mutate: async (uid) => {
          await adminDb().collection("users").doc(uid).update({ role: "associate" })
        },
      },
      {
        code: "not_member",
        mutate: async (uid, matterId) => {
          await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).delete()
        },
      },
      {
        code: "clearance",
        mutate: async (uid) => {
          await adminDb().collection("users").doc(uid).update({ clearanceLevel: "public" })
        },
      },
    ]
    for (const item of standing) {
      const sample = await newFirm()
      const sampleRecorder = await extraPartner(sample)
      const opened = await unverifiedDraft(sample)
      const sampleOverride = await overrideGate(sample, sampleRecorder, opened.draft.draftId, 1, opened.gated.resultId)
      await approveDraft(sample, sample.approver, opened.draft.draftId, 1, opened.gated.resultId, {
        acknowledgedOverrideId: sampleOverride.override.overrideId,
      })
      await item.mutate(sampleRecorder.uid, sample.matterId)
      const res = await createPackage(sample.editor, sample.firmId, sample.matterId, opened.draft.draftId)
      expect(res.status, `${item.code} ${JSON.stringify(res.body)}`).toBe(403)
      expect(codeOf(res.body), item.code).toBe(item.code)
    }

    const invalidated = await newFirm()
    const invalidatedRecorder = await extraPartner(invalidated)
    const opened = await unverifiedDraft(invalidated)
    const openedOverride = await overrideGate(invalidated, invalidatedRecorder, opened.draft.draftId, 1, opened.gated.resultId)
    await approveDraft(invalidated, invalidated.approver, opened.draft.draftId, 1, opened.gated.resultId, {
      acknowledgedOverrideId: openedOverride.override.overrideId,
    })
    await adminDb().collection("draft_gate_overrides").doc(`${opened.draft.draftId}_1`).update({ invalidatedAt: Timestamp.now() })
    const dead = await createPackage(invalidated.editor, invalidated.firmId, invalidated.matterId, opened.draft.draftId)
    expect(dead.status, JSON.stringify(dead.body)).toBe(422)
    expect(codeOf(dead.body)).toBe("citation_gate_required")
  })
})

describe.skipIf(!EMULATORS)("package decision independence (R3A-005)", () => {
  async function pendingPackage(actor: Member, firm: { firmId: string; matterId: string }, draftId: string): Promise<string> {
    const created = await createPackage(actor, firm.firmId, firm.matterId, draftId)
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    const packageId = packageIdOf(created.body)
    expect(packageId).not.toBe("")
    return packageId
  }

  it("refuses the author and an editor, and allows an independent partner", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    await saveVersion(firm, firm.editor, draft.draftId, 1, EXTRA)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 2)
    expect(gated.status).toBe("OK")
    await approveDraft(firm, firm.approver, draft.draftId, 2, gated.resultId)
    const packageId = await pendingPackage(firm.approver, firm, draft.draftId)
    const author = await decidePackage(firm.author, firm.firmId, packageId)
    expect(author.status, JSON.stringify(author.body)).toBe(403)
    expect(codeOf(author.body)).toBe("independent_approver_required")
    const editor = await decidePackage(firm.editor, firm.firmId, packageId)
    expect(editor.status, JSON.stringify(editor.body)).toBe(403)
    expect(codeOf(editor.body)).toBe("independent_approver_required")
    expect((await adminDb().collection("filing_packages").doc(packageId).get()).data()?.status).toBe("pending_partner_approval")
    const allowed = await decidePackage(firm.approver, firm.firmId, packageId)
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200)
    expect((await adminDb().collection("filing_packages").doc(packageId).get()).data()?.status).toBe("approved")
  })

  it("refuses the partner who recorded the active override, including when that partner approved the draft", async () => {
    const firm = await newFirm()
    const { draft, gated } = await (async () => {
      const opened = await createDraft(firm, firm.author, UNVERIFIED_BODY)
      const result = await gateDraft(firm, firm.author, opened.draftId, 1)
      expect(result.status).not.toBe("OK")
      return { draft: opened, gated: result }
    })()
    const recorded = await overrideGate(firm, firm.approver, draft.draftId, 1, gated.resultId)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId, {
      acknowledgedOverrideId: recorded.override.overrideId,
    })
    const packageId = await pendingPackage(firm.editor, firm, draft.draftId)
    const recorder = await decidePackage(firm.approver, firm.firmId, packageId)
    expect(recorder.status, JSON.stringify(recorder.body)).toBe(403)
    expect(codeOf(recorder.body)).toBe("independent_approver_required")
    const author = await decidePackage(firm.author, firm.firmId, packageId)
    expect(author.status, JSON.stringify(author.body)).toBe(403)
    expect(codeOf(author.body)).toBe("independent_approver_required")
    const outsider = await extraPartner(firm)
    const allowed = await decidePackage(outsider, firm.firmId, packageId)
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200)

    const separate = await newFirm()
    const opened = await createDraft(separate, separate.author, UNVERIFIED_BODY)
    const gatedSeparate = await gateDraft(separate, separate.author, opened.draftId, 1)
    const recorderPartner = await extraPartner(separate)
    const override = await overrideGate(separate, recorderPartner, opened.draftId, 1, gatedSeparate.resultId)
    await approveDraft(separate, separate.approver, opened.draftId, 1, gatedSeparate.resultId, {
      acknowledgedOverrideId: override.override.overrideId,
    })
    const secondId = await pendingPackage(separate.editor, separate, opened.draftId)
    const refused = await decidePackage(recorderPartner, separate.firmId, secondId)
    expect(refused.status, JSON.stringify(refused.body)).toBe(403)
    expect(codeOf(refused.body)).toBe("independent_approver_required")
    const passed = await decidePackage(separate.approver, separate.firmId, secondId)
    expect(passed.status, JSON.stringify(passed.body)).toBe(200)
  })

  it("still lets the author reject a package", async () => {
    const firm = await newFirm()
    const draft = await createDraft(firm, firm.author)
    const gated = await gateDraft(firm, firm.author, draft.draftId, 1)
    await approveDraft(firm, firm.approver, draft.draftId, 1, gated.resultId)
    const packageId = await pendingPackage(firm.editor, firm, draft.draftId)
    const rejected = await decidePackage(firm.author, firm.firmId, packageId, "reject")
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200)
    expect((await adminDb().collection("filing_packages").doc(packageId).get()).data()?.status).toBe("rejected")
  })
})
