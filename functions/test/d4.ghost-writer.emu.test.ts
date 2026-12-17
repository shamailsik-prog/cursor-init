import { createHash } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { adminDb } from "../src/admin"
import { firmConfigRef } from "../src/p1/config"
import { setP1TransportForTests } from "../src/p1/transport"
import { REQUIRES_VERIFICATION } from "../src/d4/ghostWriter/types"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]

type Generated = {
  draft: { draftId: string; currentVersion: number; origin?: string; requiresHumanReview?: boolean }
  version: number
  body: string
  title: string
  origin: "ai"
  requiresHumanReview: true
  neverAutoFiled: true
  provenance: {
    origin: "ai"
    mode: "template" | "provider"
    model: string | null
    provider: string | null
    familyId: string
    documentTypeId: string
    sources: { vaultDocumentIds: string[]; statutePinIds: string[]; citationPins: Array<{ citation: string; locator: string }> }
  }
  gateStatus: string
}

const generateApi = viaApi<Generated>("generateDraft")
const listApi = viaApi<{
  matterId: string
  families: Array<{ id: string }>
  facts: { title: string; parties: string[] }
  documents: Array<{ documentId: string }>
  statutePins: Array<{ pinId: string; sectionNumber: string }>
}>("listSourceMaterial")
const getApi = viaApi<{ draftId: string; version: number; body: string; origin?: string; provenance?: { mode?: string } }>("getDraft")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

type Member = { uid: string; token: string }
type Firm = { firmId: string; matterId: string; P: Member; A: Member; intern: Member }

async function addMember(firmId: string, matterId: string, uid: string): Promise<void> {
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, classification: "internal" })
}

async function newFirm(): Promise<Firm> {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  const matterId = uniq("matter")
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, classification: "internal", title: "Synthetic recovery 2099", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
  const mint = async (role: string): Promise<Member> => {
    const m = await mintIdToken(claims(firmId, role))
    await addMember(firmId, matterId, m.uid)
    return m
  }
  const [P, A, intern] = [await mint("partner"), await mint("associate"), await mint("intern")]
  return { firmId, matterId, P, A, intern }
}

const send = <T>(api: (c: never) => Promise<T>, f: Firm, m: Member, data: Record<string, unknown>): Promise<T> =>
  api({ token: m.token, data: { firmId: f.firmId, ...data } } as never)

function expectErr(err: ApiError, status: number, code: string): void {
  expect({ status: err.status, code: err.code }).toEqual({ status, code })
}

const PIN = { citation: "PLD 2099 SC 1", locator: "p. 12" }

async function pinStatute(f: Firm, sectionNumber = "151"): Promise<string> {
  const pinId = uniq("pin")
  await adminDb()
    .collection("statute_pins")
    .doc(pinId)
    .set({
      firmId: f.firmId,
      matterId: f.matterId,
      sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      statuteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sectionNumber,
      asAt: "2099-01-01",
      createdBy: f.P.uid,
      createdAt: Timestamp.now(),
      classification: "internal",
    })
  return pinId
}

describe.skipIf(!EMULATORS)("Ghost Writer generateDraft", () => {
  afterEach(() => {
    for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
    setP1TransportForTests(null)
  })

  it("writes a new AI draft version from the template fallback, with provenance, audit and no filing", async () => {
    const f = await newFirm()
    const pinId = await pinStatute(f)
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      includeFacts: true,
      factsText: "Demand made on 2 January 2099.",
      citationPins: [PIN],
      statutePinIds: [pinId],
    })
    expect(result.origin).toBe("ai")
    expect(result.requiresHumanReview).toBe(true)
    expect(result.neverAutoFiled).toBe(true)
    expect(result.provenance.mode).toBe("template")
    expect(result.provenance.provider).toBeNull()
    expect(result.version).toBe(1)
    expect(result.body).toContain("Human review is required")
    expect(result.body).toContain("PLD 2099 SC 1 at p. 12")
    expect(result.body).toContain("Section 151")
    expect(result.body.toLowerCase()).not.toContain("whatsapp")

    const draftId = result.draft.draftId
    const stored = (await adminDb().collection("drafts").doc(draftId).get()).data()
    expect(stored).toMatchObject({
      firmId: f.firmId,
      matterId: f.matterId,
      origin: "ai",
      requiresHumanReview: true,
      currentVersion: 1,
      status: "draft",
    })
    const version = (await adminDb().collection("draft_versions").doc(`${draftId}_1`).get()).data()
    expect(version?.kind).toBe("generate")
    expect(version?.origin).toBe("ai")
    expect(version?.bodySha256).toBe(sha(result.body))
    expect(version?.provenance).toMatchObject({ origin: "ai", mode: "template", familyId: "memo" })

    const generated = (await adminDb().collection("events").doc(`${draftId}_1_generated`).get()).data()
    expect(generated?.name).toBe("draft.generated")
    expect(generated?.payload).toMatchObject({ neverAutoFiled: true, version: 1 })

    const audits = await adminDb()
      .collection("audit_log")
      .where("actorId", "==", f.P.uid)
      .where("action", "==", "draft.create")
      .where("target", "==", `drafts/${draftId}`)
      .get()
    expect(audits.docs.some((row) => row.data().decision === "allow")).toBe(true)

    const read = await send(getApi, f, f.P, { draftId })
    expect(read.origin).toBe("ai")
    expect(read.provenance?.mode).toBe("template")
  })

  it("appends a new version on an existing draft and never overwrites version 1", async () => {
    const f = await newFirm()
    const first = await send(generateApi, f, f.P, { matterId: f.matterId, family: "affidavit", citationPins: [PIN] })
    const draftId = first.draft.draftId
    const v1 = (await adminDb().collection("draft_versions").doc(`${draftId}_1`).get()).data()
    const second = await send(generateApi, f, f.A, {
      draftId,
      baseVersion: 1,
      family: "memo",
      citationPins: [PIN],
      factsText: "Second generation 2099.",
    })
    expect(second.version).toBe(2)
    expect(second.draft.currentVersion).toBe(2)
    const still = (await adminDb().collection("draft_versions").doc(`${draftId}_1`).get()).data()
    expect(still?.bodySha256).toBe(v1?.bodySha256)
    expect(still?.kind).toBe("generate")
    const v2 = (await adminDb().collection("draft_versions").doc(`${draftId}_2`).get()).data()
    expect(v2?.kind).toBe("generate")
    expect(v2?.bodySha256).not.toBe(v1?.bodySha256)
  })

  it("the mocked provider path grounds unpinned citations and still requires human review", async () => {
    const f = await newFirm()
    await firmConfigRef(f.firmId).set({ monthlyBudgetMicroUsd: 1_000_000_000 })
    setP1TransportForTests({
      async send() {
        return {
          text: "This draft cites PLD 2099 SC 1 and invents PLD 2099 SC 99. Section 499 is not on the file.",
          inputTokens: 20,
          outputTokens: 20,
        }
      },
    })
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      citationPins: [PIN],
    })
    expect(result.provenance.mode).toBe("provider")
    expect(result.provenance.provider).toBe("ai-gateway")
    expect(result.requiresHumanReview).toBe(true)
    expect(result.neverAutoFiled).toBe(true)
    expect(result.body).toContain("PLD 2099 SC 1")
    expect(result.body).toContain(`PLD 2099 SC 99 ${REQUIRES_VERIFICATION}`)
    expect(result.body).toContain(`Section 499 ${REQUIRES_VERIFICATION}`)
  })

  it("empty document and statute selections send nothing; listSourceMaterial still discovers them", async () => {
    const f = await newFirm()
    const docId = uniq("doc")
    const pinId = await pinStatute(f)
    await adminDb().collection("documents").doc(docId).set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: "internal",
      createdAt: Timestamp.now(),
    })
    await adminDb().collection("document_vault_meta").doc(docId).set({
      firmId: f.firmId,
      title: "Demand letter 2099",
      filename: "demand.pdf",
    })
    const listed = await send(listApi, f, f.P, { matterId: f.matterId })
    expect(listed.documents.map((row) => row.documentId)).toContain(docId)
    expect(listed.statutePins.map((row) => row.pinId)).toContain(pinId)
    const generated = await send(generateApi, f, f.P, { matterId: f.matterId, family: "memo" })
    expect(generated.provenance.sources.vaultDocumentIds).toEqual([])
    expect(generated.provenance.sources.statutePinIds).toEqual([])
  })

  it("restricted vault material is refused without clearance and never sent when omitted", async () => {
    const f = await newFirm()
    const low = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, low.uid)
    const secretId = uniq("doc")
    await adminDb().collection("documents").doc(secretId).set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: "privileged-restricted",
      createdAt: Timestamp.now(),
    })
    const denied = await apiErrorOf(
      send(generateApi, f, { uid: low.uid, token: low.token }, {
        matterId: f.matterId,
        family: "memo",
        documentIds: [secretId],
      })
    )
    expectErr(denied, 403, "clearance")
    const ok = await send(generateApi, f, { uid: low.uid, token: low.token }, { matterId: f.matterId, family: "memo" })
    expect(ok.provenance.sources.vaultDocumentIds).not.toContain(secretId)

    await adminDb().collection("document_vault_meta").doc(secretId).set({
      firmId: f.firmId,
      title: "Privileged note 2099",
      filename: "note.pdf",
    })
    const raised = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      documentIds: [secretId],
    })
    expect(raised.provenance.sources.vaultDocumentIds).toContain(secretId)
    const stored = (await adminDb().collection("drafts").doc(raised.draft.draftId).get()).data()
    expect(stored?.classification).toBe("privileged-restricted")
    const hidden = await apiErrorOf(send(getApi, f, { uid: low.uid, token: low.token }, { draftId: raised.draft.draftId }))
    expect(hidden.status).toBeGreaterThanOrEqual(400)
  })

  it("a privileged requested label is applied before the provider is contacted", async () => {
    const f = await newFirm()
    await firmConfigRef(f.firmId).set({ monthlyBudgetMicroUsd: 1_000_000_000 })
    let contacted = false
    setP1TransportForTests({
      async send() {
        contacted = true
        return { text: "should not run", inputTokens: 1, outputTokens: 1 }
      },
    })
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      classification: "privileged-restricted",
      factsText: "Privileged chronology 2099.",
      citationPins: [PIN],
    })
    expect(contacted).toBe(false)
    expect(result.provenance.mode).toBe("template")
    const stored = (await adminDb().collection("drafts").doc(result.draft.draftId).get()).data()
    expect(stored?.classification).toBe("privileged-restricted")
  })

  it("an intern is refused, and another firm cannot generate on this matter", async () => {
    const f = await newFirm()
    const internErr = await apiErrorOf(send(generateApi, f, f.intern, { matterId: f.matterId, family: "memo" }))
    expectErr(internErr, 403, "intern_channel_denied")
    const other = uniq("firm")
    await adminDb().collection("firms").doc(other).set({ name: "B", plan: "internal", rateLimits: { general: 1000 } })
    const outsider = await mintIdToken(claims(other, "partner"))
    const cross = await apiErrorOf(
      generateApi({ token: outsider.token, data: { firmId: other, matterId: f.matterId, family: "memo" } } as never)
    )
    expect(cross.status).toBeGreaterThanOrEqual(400)
    expect(await adminDb().collection("drafts").where("firmId", "==", f.firmId).get()).toMatchObject({ empty: true })
  })

  it("listSourceMaterial returns families and the matter facts, never restricted documents", async () => {
    const f = await newFirm()
    const listed = await send(listApi, f, f.P, { matterId: f.matterId })
    expect(listed.families.map((row) => row.id)).toContain("plaint")
    expect(listed.facts.title).toBe("Synthetic recovery 2099")
    expect(listed.documents).toEqual([])
  })
})

describe.skipIf(!EMULATORS)("Ghost Writer keys stay cleared", () => {
  it("no provider key is present in the test process", () => {
    for (const name of PROVIDER_KEY_ENV_NAMES) {
      expect(process.env[name], name).toBeUndefined()
    }
  })
})
