import { createHash, randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { afterEach, describe, expect, it } from "vitest"
import { setProviderConfigForTests } from "@/platform/p1/providerPolicy"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { adminDb } from "../src/admin"
import { firmConfigRef } from "../src/p1/config"
import { setP1TransportForTests } from "../src/p1/transport"
import { GHOST_WRITER_PURPOSE, HUMAN_REVIEW_BANNER, REQUIRES_VERIFICATION } from "../src/d4/ghostWriter/types"
import { SYSTEM_POLICIES } from "@/platform/p1/systemPolicy"
import type { P1Message } from "../src/p1/transport"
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
const saveApi = viaApi<{ saved: boolean; draft: { currentVersion: number; origin?: string } }>("saveDraftVersion")
const listApi = viaApi<{
  matterId: string
  families: Array<{ id: string }>
  facts: { title: string; parties: string[] }
  documents: Array<{ documentId: string; title: string; filename: string; classification: string }>
  statutePins: Array<{ pinId: string; sectionId: string; sectionNumber: string; locator: string }>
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

async function pinCase(f: Firm, citation = PIN.citation, extra: Record<string, unknown> = {}): Promise<void> {
  await adminDb()
    .collection("citation_pins")
    .doc(uniq("cpin"))
    .set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: extra.classification ?? "internal",
      citation,
      judgmentId: "11111111-1111-4111-8111-111111111111",
      caseTitle: "Synthetic 2099",
      createdBy: f.P.uid,
      ...extra,
    })
}

async function pinStatute(f: Firm, sectionNumber = "151", extra: Record<string, unknown> = {}): Promise<string> {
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
      instrument: extra.instrument ?? "CPC",
      ...extra,
    })
  return pinId
}

describe.skipIf(!EMULATORS)("Ghost Writer generateDraft", () => {
  afterEach(() => {
    for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
    setP1TransportForTests(null)
    setProviderConfigForTests(null)
  })

  it("writes a new AI draft version from the template fallback, with provenance, audit and no filing", async () => {
    const f = await newFirm()
    const pinId = await pinStatute(f)
    await pinCase(f)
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
    await pinCase(f)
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
    expect(result.body).not.toContain(`PLD 2099 SC 1 ${REQUIRES_VERIFICATION}`)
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
    expectErr(denied, 404, "not_found")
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
    expect(listed.families.map((row) => row.id)).not.toContain("application_crpc")
    expect(listed.facts.title).toBe("Synthetic recovery 2099")
    expect(listed.documents).toEqual([])
  })

  it("an unverified free-text pin is tagged and is not described as pinned", async () => {
    const f = await newFirm()
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      citationPins: [{ citation: "Fake Citation XYZ 1999", locator: "p. 1" }],
    })
    expect(result.body).toContain("Fake Citation XYZ 1999")
    expect(result.body).toContain(REQUIRES_VERIFICATION)
    expect(result.body).not.toContain("as pinned on this matter")
  })

  it("M09: a same-matter vault document above clearance is 404 not_found, not 403", async () => {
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
    expectErr(denied, 404, "not_found")
  })

  it("M13: regen locks the family and requires baseVersion", async () => {
    const f = await newFirm()
    const first = await send(generateApi, f, f.P, { matterId: f.matterId, family: "affidavit", citationPins: [PIN] })
    const draftId = first.draft.draftId
    const missing = await apiErrorOf(send(generateApi, f, f.P, { draftId, family: "affidavit" }))
    expectErr(missing, 400, "base_version_required")
    const mismatch = await apiErrorOf(
      send(generateApi, f, f.P, { draftId, baseVersion: 1, family: "memo" })
    )
    expect(mismatch.status).toBe(422)
    expect(mismatch.code).toBe("family_mismatch")
    const locked = await send(generateApi, f, f.P, { draftId, baseVersion: 1, factsText: "Regen 2099." })
    expect(locked.version).toBe(2)
    expect(locked.provenance.familyId).toBe("affidavit")
    expect(locked.provenance.documentTypeId).toBe("affidavit")
  })

  it("M23: a High Court matter refuses a CrPC application; a District matter accepts it", async () => {
    const f = await newFirm()
    const refused = await apiErrorOf(send(generateApi, f, f.P, { matterId: f.matterId, family: "application_crpc" }))
    expect(refused.status).toBe(422)
    expect(refused.code).toBe("court_mismatch")
    const districtId = uniq("matter")
    await adminDb()
      .collection("matters")
      .doc(districtId)
      .set({
        firmId: f.firmId,
        classification: "internal",
        title: "District FIR 2099",
        stage: "pre_filing",
        status: "open",
        courtId: "DSJ_KHI_EAST",
        createdAt: Timestamp.now(),
      })
    await addMember(f.firmId, districtId, f.P.uid)
    const listed = await send(listApi, f, f.P, { matterId: districtId })
    expect(listed.families.map((row) => row.id)).toContain("application_crpc")
    const ok = await send(generateApi, f, f.P, { matterId: districtId, family: "application_crpc" })
    expect(ok.provenance.familyId).toBe("application_crpc")
  })

  it("M14: eleven requested vault ids are 400; requested ids beyond the first ten stored docs are still read", async () => {
    const f = await newFirm()
    const tooMany = await apiErrorOf(
      send(generateApi, f, f.P, {
        matterId: f.matterId,
        family: "memo",
        documentIds: Array.from({ length: 11 }, (_, i) => `doc${String(i).padStart(2, "0")}`),
      })
    )
    expectErr(tooMany, 400, "too_many_documents")
    const ids: string[] = []
    for (let i = 0; i < 12; i += 1) {
      const id = `${f.firmId}_v${String(i).padStart(2, "0")}`
      ids.push(id)
      await adminDb().collection("documents").doc(id).set({
        firmId: f.firmId,
        matterId: f.matterId,
        classification: "internal",
        createdAt: Timestamp.now(),
      })
      await adminDb().collection("document_vault_meta").doc(id).set({
        firmId: f.firmId,
        title: `Vault ${i} 2099`,
        filename: `v${i}.pdf`,
      })
    }
    const generated = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      documentIds: [ids[10], ids[11]],
    })
    expect(generated.provenance.sources.vaultDocumentIds).toEqual([ids[10], ids[11]])
  })

  it("a privileged statute pin raises the draft classification", async () => {
    const f = await newFirm()
    const pinId = await pinStatute(f, "151", { classification: "privileged", instrument: "CPC" })
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      statutePinIds: [pinId],
    })
    const stored = (await adminDb().collection("drafts").doc(result.draft.draftId).get()).data()
    expect(stored?.classification).toBe("privileged")
  })

  it("M20: a manual save of an AI draft keeps origin and provenance on the new version", async () => {
    const f = await newFirm()
    const first = await send(generateApi, f, f.P, { matterId: f.matterId, family: "memo", citationPins: [PIN] })
    const saved = await send(saveApi, f, f.P, {
      draftId: first.draft.draftId,
      baseVersion: 1,
      title: first.title,
      body: `${first.body}\nEdited by counsel in 2099.`,
    })
    expect(saved.saved).toBe(true)
    expect(saved.draft.currentVersion).toBe(2)
    const v2 = (await adminDb().collection("draft_versions").doc(`${first.draft.draftId}_2`).get()).data()
    expect(v2?.kind).toBe("save")
    expect(v2?.origin).toBe("ai")
    expect(v2?.provenance).toMatchObject({ origin: "ai", mode: "template", familyId: "memo" })
    const read = await send(getApi, f, f.P, { draftId: first.draft.draftId })
    expect(read.origin).toBe("ai")
    expect(read.provenance?.mode).toBe("template")
  })

  it("M17: the mocked provider is called with the ghost-writer prose system message", async () => {
    const f = await newFirm()
    await firmConfigRef(f.firmId).set({ monthlyBudgetMicroUsd: 1_000_000_000 })
    let captured: P1Message[] | null = null
    setP1TransportForTests({
      async send({ messages }) {
        captured = messages
        return { text: "Working draft of the memo for 2099.", inputTokens: 20, outputTokens: 12 }
      },
    })
    const result = await send(generateApi, f, f.P, { matterId: f.matterId, family: "memo", citationPins: [PIN] })
    expect(result.provenance.mode).toBe("provider")
    expect(captured).not.toBeNull()
    expect(captured![0]?.role).toBe("system")
    expect(captured![0]?.content).toBe(SYSTEM_POLICIES[GHOST_WRITER_PURPOSE].text)
    expect(captured![0]?.content).toContain("continuous prose")
    expect(captured![0]?.content).not.toContain("Reply with one JSON object and nothing else")
    for (const name of PROVIDER_KEY_ENV_NAMES) expect(process.env[name], name).toBeUndefined()
  })
})

describe.skipIf(!EMULATORS)("Ghost Writer generateDraft idempotency (MED-2)", () => {
  afterEach(() => {
    for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
    setP1TransportForTests(null)
    setProviderConfigForTests(null)
  })

  it("M08: after a clearance drop the same key replays redacted and never the draft body", async () => {
    const f = await newFirm()
    const key = randomUUID()
    const data = {
      firmId: f.firmId,
      matterId: f.matterId,
      family: "memo",
      classification: "privileged",
      factsText: "SECRET_CHRONOLOGY_TOKEN_2099",
    }
    const first = await generateApi({ token: f.P.token, data, headers: { "idempotency-key": key } } as never)
    expect(first.body).toContain("SECRET_CHRONOLOGY_TOKEN_2099")
    const stored = (await adminDb().collection("idempotency_keys").doc(`${f.firmId}_${key}`).get()).data()
    expect(JSON.stringify(stored)).not.toContain("SECRET_CHRONOLOGY_TOKEN_2099")
    expect(JSON.stringify(stored)).not.toContain(first.body.slice(40, 120))
    await adminDb().collection("users").doc(f.P.uid).update({ clearanceLevel: "internal" })
    const replay = await generateApi({ token: f.P.token, data, headers: { "idempotency-key": key } } as never)
    expect(replay).toEqual({ redacted: true, reused: true })
  })

  it("after membership removal the same key replays redacted and never the draft body", async () => {
    const f = await newFirm()
    const key = randomUUID()
    const data = {
      firmId: f.firmId,
      matterId: f.matterId,
      family: "memo",
      classification: "privileged",
      factsText: "MEMBERSHIP_REVOKE_TOKEN_2099",
    }
    const first = await generateApi({ token: f.P.token, data, headers: { "idempotency-key": key } } as never)
    expect(first.body).toContain("MEMBERSHIP_REVOKE_TOKEN_2099")
    const stored = (await adminDb().collection("idempotency_keys").doc(`${f.firmId}_${key}`).get()).data()
    expect(JSON.stringify(stored)).not.toContain("MEMBERSHIP_REVOKE_TOKEN_2099")
    await adminDb().collection("matter_members").doc(`${f.matterId}_${f.P.uid}`).delete()
    const replay = await generateApi({ token: f.P.token, data, headers: { "idempotency-key": key } } as never)
    expect(replay).toEqual({ redacted: true, reused: true })
  })
})

describe.skipIf(!EMULATORS)("Ghost Writer R3 mutants (exact HTTP)", () => {
  afterEach(() => {
    for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
    setP1TransportForTests(null)
    setProviderConfigForTests(null)
  })

  async function enableProvider(f: Firm, text: string): Promise<{ calls: () => number }> {
    await firmConfigRef(f.firmId).set({ monthlyBudgetMicroUsd: 1_000_000_000 })
    let calls = 0
    setP1TransportForTests({
      async send() {
        calls += 1
        return { text, inputTokens: 12, outputTokens: 8 }
      },
    })
    return { calls: () => calls }
  }

  it("listSourceMaterial: a same-firm non-member is 403 not_member; another firm is 404 not_found", async () => {
    const f = await newFirm()
    const sameFirm = await mintIdToken(claims(f.firmId, "partner"))
    const nonMember = await apiErrorOf(
      send(listApi, f, { uid: sameFirm.uid, token: sameFirm.token }, { matterId: f.matterId })
    )
    expect({ status: nonMember.status, code: nonMember.code }).toEqual({ status: 403, code: "not_member" })
    const other = uniq("firm")
    await adminDb().collection("firms").doc(other).set({ name: "B", plan: "internal", rateLimits: { general: 1000 } })
    const outsider = await mintIdToken(claims(other, "partner"))
    const cross = await apiErrorOf(
      listApi({ token: outsider.token, data: { firmId: other, matterId: f.matterId } } as never)
    )
    expect({ status: cross.status, code: cross.code }).toEqual({ status: 404, code: "not_found" })
  })

  it("listSourceMaterial: low clearance omits restricted vault docs and statute pins", async () => {
    const f = await newFirm()
    const low = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, low.uid)
    const openId = `${f.firmId}_open`
    const secretId = `${f.firmId}_secret`
    await adminDb().collection("documents").doc(openId).set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: "internal",
      createdAt: Timestamp.now(),
    })
    await adminDb().collection("document_vault_meta").doc(openId).set({
      firmId: f.firmId,
      title: "Open note 2099",
      filename: "open.pdf",
    })
    await adminDb().collection("documents").doc(secretId).set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: "privileged-restricted",
      createdAt: Timestamp.now(),
    })
    await adminDb().collection("document_vault_meta").doc(secretId).set({
      firmId: f.firmId,
      title: "Secret note 2099",
      filename: "secret.pdf",
    })
    const openPin = await pinStatute(f, "151", { instrument: "CPC", classification: "internal" })
    const secretPin = await pinStatute(f, "302", { instrument: "PPC", classification: "privileged-restricted" })
    const partnerList = await send(listApi, f, f.P, { matterId: f.matterId })
    expect(partnerList.documents.map((row) => row.documentId).sort()).toEqual([openId, secretId].sort())
    expect(partnerList.statutePins.map((row) => row.pinId).sort()).toEqual([openPin, secretPin].sort())
    const lowList = await send(listApi, f, { uid: low.uid, token: low.token }, { matterId: f.matterId })
    expect(lowList.documents).toEqual([
      { documentId: openId, title: "Open note 2099", filename: "open.pdf", classification: "internal" },
    ])
    expect(lowList.statutePins).toEqual([
      { pinId: openPin, sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", sectionNumber: "151", locator: "as at 2099-01-01" },
    ])
  })

  it("callP1 records the confidential classification under the DPA test config", async () => {
    const f = await newFirm()
    setProviderConfigForTests({ "ai-gateway": { dpaExecuted: true, inRegion: false } })
    const provider = await enableProvider(f, "Working draft of the memo for 2099.")
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      classification: "confidential",
    })
    expect(result.provenance.mode).toBe("provider")
    expect(provider.calls()).toBe(1)
    const logs = await adminDb().collection("ai_usage_logs").where("firmId", "==", f.firmId).get()
    expect(logs.docs.map((row) => row.data().classification)).toEqual(["confidential"])
    const stored = (await adminDb().collection("drafts").doc(result.draft.draftId).get()).data()
    expect(stored?.classification).toBe("confidential")
  })

  it("the provider path body is the banner, a blank line, then the provider text", async () => {
    const f = await newFirm()
    const text = "Working draft of the memo for 2099."
    await enableProvider(f, text)
    const result = await send(generateApi, f, f.P, { matterId: f.matterId, family: "memo" })
    expect(result.provenance.mode).toBe("provider")
    expect(result.body).toBe(`${HUMAN_REVIEW_BANNER}\n\n${text}\n`)
  })

  it("generateDraft membership precheck runs before any provider call", async () => {
    const f = await newFirm()
    const provider = await enableProvider(f, "should not run")
    const sameFirm = await mintIdToken(claims(f.firmId, "partner"))
    const denied = await apiErrorOf(
      send(generateApi, f, { uid: sameFirm.uid, token: sameFirm.token }, { matterId: f.matterId, family: "memo" })
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 403, code: "not_member" })
    expect(provider.calls()).toBe(0)
  })

  it("the vault classification floor is stored on the draft", async () => {
    const f = await newFirm()
    const secretId = uniq("doc")
    await adminDb().collection("documents").doc(secretId).set({
      firmId: f.firmId,
      matterId: f.matterId,
      classification: "privileged-restricted",
      createdAt: Timestamp.now(),
    })
    await adminDb().collection("document_vault_meta").doc(secretId).set({
      firmId: f.firmId,
      title: "Privileged note 2099",
      filename: "note.pdf",
    })
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      documentIds: [secretId],
    })
    const stored = (await adminDb().collection("drafts").doc(result.draft.draftId).get()).data()
    expect(stored?.classification).toBe("privileged-restricted")
    expect(result.provenance.sources.vaultDocumentIds).toEqual([secretId])
  })

  it("a cross-matter vault document id is 404 not_found", async () => {
    const f = await newFirm()
    const otherMatter = uniq("matter")
    await adminDb()
      .collection("matters")
      .doc(otherMatter)
      .set({
        firmId: f.firmId,
        classification: "internal",
        title: "Other 2099",
        stage: "pre_filing",
        status: "open",
        courtId: "SHC",
        createdAt: Timestamp.now(),
      })
    await addMember(f.firmId, otherMatter, f.P.uid)
    const otherDoc = uniq("doc")
    await adminDb().collection("documents").doc(otherDoc).set({
      firmId: f.firmId,
      matterId: otherMatter,
      classification: "internal",
      createdAt: Timestamp.now(),
    })
    const denied = await apiErrorOf(
      send(generateApi, f, f.P, { matterId: f.matterId, family: "memo", documentIds: [otherDoc] })
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
  })

  it("an unverified pin's variant spelling is tagged on the provider path", async () => {
    const f = await newFirm()
    const text = "Relies on P.L.D. 2099 SC 99."
    await enableProvider(f, text)
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      citationPins: [{ citation: "P.L.D. 2099 SC 99", locator: "p. 1" }],
    })
    expect(result.provenance.mode).toBe("provider")
    expect(result.body).toBe(`${HUMAN_REVIEW_BANNER}\n\nRelies on P.L.D. 2099 SC 99 ${REQUIRES_VERIFICATION}.\n`)
  })

  it("a citation_pins row above clearance stays unverified and is tagged", async () => {
    const f = await newFirm()
    const low = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, low.uid)
    await pinCase(f, PIN.citation, { classification: "privileged-restricted" })
    const text = "Relies on PLD 2099 SC 1."
    await enableProvider(f, text)
    const result = await send(generateApi, f, { uid: low.uid, token: low.token }, {
      matterId: f.matterId,
      family: "memo",
      citationPins: [PIN],
    })
    expect(result.provenance.mode).toBe("provider")
    expect(result.body).toBe(`${HUMAN_REVIEW_BANNER}\n\nRelies on PLD 2099 SC 1 ${REQUIRES_VERIFICATION}.\n`)
  })

  it("a bare section is tagged when the pin stores a null instrument", async () => {
    const f = await newFirm()
    const pinId = await pinStatute(f, "151", { instrument: null })
    const text = "Counsel relies on Section 151."
    await enableProvider(f, text)
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      statutePinIds: [pinId],
    })
    expect(result.provenance.mode).toBe("provider")
    expect(result.body).toBe(`${HUMAN_REVIEW_BANNER}\n\nCounsel relies on Section 151 ${REQUIRES_VERIFICATION}.\n`)
  })

  it("Order/Rule subset: a pin of rules 1 and 2 grounds Rule 1 and tags Rule 3", async () => {
    const f = await newFirm()
    const pinId = await pinStatute(f, "39", { instrument: "CPC", orderNumber: "39", ruleNumbers: ["1", "2"] })
    const text = "Order XXXIX Rule 1 CPC. Order XXXIX Rules 1 and 3 CPC. Order VII Rule 11 CPC."
    await enableProvider(f, text)
    const result = await send(generateApi, f, f.P, {
      matterId: f.matterId,
      family: "memo",
      statutePinIds: [pinId],
    })
    expect(result.provenance.mode).toBe("provider")
    expect(result.body).toBe(
      `${HUMAN_REVIEW_BANNER}\n\nOrder XXXIX Rule 1 CPC. Order XXXIX Rules 1 and 3 CPC ${REQUIRES_VERIFICATION}. Order VII Rule 11 CPC ${REQUIRES_VERIFICATION}.\n`
    )
  })

  it("an above-clearance statute pin is 404 not_found", async () => {
    const f = await newFirm()
    const low = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, low.uid)
    const pinId = await pinStatute(f, "151", { classification: "privileged-restricted", instrument: "CPC" })
    const denied = await apiErrorOf(
      send(generateApi, f, { uid: low.uid, token: low.token }, {
        matterId: f.matterId,
        family: "memo",
        statutePinIds: [pinId],
      })
    )
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 404, code: "not_found" })
  })
})

describe.skipIf(!EMULATORS)("Ghost Writer keys stay cleared", () => {
  it("no provider key is present in the test process", () => {
    for (const name of PROVIDER_KEY_ENV_NAMES) {
      expect(process.env[name], name).toBeUndefined()
    }
  })
})
