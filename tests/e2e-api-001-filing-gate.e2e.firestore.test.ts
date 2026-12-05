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

async function createPackage(actor: Member, firmId: string, matterId: string, draftId: string): Promise<{ status: number; body: Record<string, unknown> }> {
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
      }),
    })
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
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
})
