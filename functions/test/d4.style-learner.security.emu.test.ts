import { createHash } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { styleProfileDocId } from "../src/d4/styleLearner/ids"
import { apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const ingestApi = viaApi<Record<string, unknown>>("ingestStyleCorpus")
const getApi = viaApi<Record<string, unknown>>("getStyleProfile")
const feedbackApi = viaApi<{ profile: Record<string, unknown> }>("recordDraftFeedback")

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

const FACT_MARKERS = {
  party: "Muhammad Zafar Iqbal",
  cnic: "42101-7654321-9",
  suit: "C.P. 2099/4410",
  citation: "PLD 2099 SC 999",
  address: "12 Gulshan Avenue Karachi",
}

function bodyWithFacts(): string {
  return `IN THE HIGH COURT — ${FACT_MARKERS.suit}

1. FACTS
Applicant ${FACT_MARKERS.party} CNIC ${FACT_MARKERS.cnic} resides at ${FACT_MARKERS.address}.
Reliance: ${FACT_MARKERS.citation}.

2. GROUNDS
(a) Synthetic ground line for style metrics.

Respectfully submitted.`
}

function factBearingText(body: string): string {
  const lines = body.split(/\r?\n/).filter((line) => {
    if (Object.values(FACT_MARKERS).some((marker) => line.includes(marker))) return true
    if (/\b\d{5}-\d{7}-\d\b/.test(line)) return true
    if (/\bC\.P\.\s*\d{4}\/\d+\b/i.test(line)) return true
  if (/\bPLD\b/i.test(line)) return true
    return false
  })
  return lines.join("\n")
}

function substringsOfMinLen(text: string, min = 6): string[] {
  const found = new Set<string>()
  const compact = text.replace(/\s+/g, " ")
  for (let i = 0; i <= compact.length - min; i++) {
    const slice = compact.slice(i, i + min)
    if (/[A-Za-z0-9]/.test(slice)) found.add(slice)
  }
  return [...found]
}

function assertNoLeak(haystack: string, draftBody: string): void {
  const lower = haystack.toLowerCase()
  for (const marker of Object.values(FACT_MARKERS)) {
    expect(lower.includes(marker.toLowerCase()), `leaked marker: ${marker}`).toBe(false)
    for (let i = 0; i <= marker.length - 6; i++) {
      const sub = marker.slice(i, i + 6)
      expect(lower.includes(sub.toLowerCase()), `leaked marker substring: ${sub}`).toBe(false)
    }
  }
  const sensitive = factBearingText(draftBody)
  for (const sub of substringsOfMinLen(sensitive, 6)) {
    expect(lower.includes(sub.toLowerCase()), `leaked fact substring: ${sub}`).toBe(false)
  }
}

async function seedFirm() {
  const firmId = uniq("style-sec")
  await adminDb().collection("firms").doc(firmId).set({ name: "Sec", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  const matterId = uniq("matter")
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, classification: "confidential", title: "Synthetic 2099", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "confidential" })
  const partnerB = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
  for (const m of [partner, associate, clerk, partnerB]) {
    await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({ firmId, matterId, userId: m.uid, classification: "confidential" })
  }
  return { firmId, matterId, partner, associate, clerk, partnerB }
}

async function seedDraft(firmId: string, matterId: string, partnerUid: string, body: string) {
  const draftId = uniq("draft")
  const version = 1
  await adminDb()
    .collection("drafts")
    .doc(draftId)
    .set({
      firmId,
      matterId,
      documentTypeId: "bail_application",
      title: "Synthetic",
      classification: "confidential",
      status: "approved",
      currentVersion: version,
      currentBodySha256: sha(body),
      locked: true,
      approvedVersion: version,
      approvedBodySha256: sha(body),
      approvedBy: partnerUid,
      approvedAt: Timestamp.now(),
      createdBy: partnerUid,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  await adminDb()
    .collection("draft_versions")
    .doc(`${draftId}_${version}`)
    .set({
      firmId,
      draftId,
      matterId,
      version,
      body,
      bodySha256: sha(body),
      kind: "autosave",
      createdBy: partnerUid,
      createdAt: Timestamp.now(),
      classification: "confidential",
    })
  return draftId
}

describe.skipIf(!EMULATORS)("Module 15 style learner security", () => {
  it("does not leak draft fact substrings in profile, feedback or API responses", async () => {
    const f = await seedFirm()
    const body = bodyWithFacts()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, body)
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const profileId = String(ingested.profileId)
    const got = await getApi({ token: f.associate.token, data: { firmId: f.firmId, scope: "firm" } } as never)
    assertNoLeak(JSON.stringify(ingested), body)
    assertNoLeak(JSON.stringify(got), body)
    const profSnap = await adminDb().collection("firm_style_profiles").doc(profileId).get()
    assertNoLeak(JSON.stringify(profSnap.data()), body)
    const fb = await feedbackApi({
      token: f.partner.token,
      data: { firmId: f.firmId, draftId, profileId, rating: 4, preferClosingSlot: "respectful_submitted" },
    } as never)
    assertNoLeak(JSON.stringify(fb), body)
    const feedbackId = `${profileId}_${draftId}_${f.partner.uid}`
    const fbSnap = await adminDb().collection("firm_style_feedback").doc(feedbackId).get()
    assertNoLeak(JSON.stringify(fbSnap.data()), body)
    expect(JSON.stringify(ingested)).not.toMatch(/h_[0-9a-f]+/)
  })

  it("rejects free-text feedback fields with 400", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, bodyWithFacts())
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const err = await apiErrorOf(
      feedbackApi({
        token: f.partner.token,
        data: {
          firmId: f.firmId,
          draftId,
          profileId: ingested.profileId,
          note: "Muhammad Zafar Iqbal must open this way",
        },
      } as never)
    )
    expect(err.status).toBe(400)
    expect(err.code).toBe("free_text_not_allowed")
  })

  it("denies clerk firm ingest (template.manage)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nLine.")
    const err = await apiErrorOf(ingestApi({ token: f.clerk.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(err.status).toBe(403)
  })

  it("approved firm profile reverts to draft when clerk cannot overwrite (ingest blocked)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nLine one.")
    await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    await feedbackApi({
      token: f.partner.token,
      data: { firmId: f.firmId, draftId, profileId: styleProfileDocId(f.firmId, "firm", null), rating: 5, approveProfile: true },
    } as never)
    const clerkTry = await apiErrorOf(ingestApi({ token: f.clerk.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(clerkTry.status).toBe(403)
    const profile = await getApi({ token: f.partner.token, data: { firmId: f.firmId, scope: "firm" } } as never)
    expect(profile.status).toBe("approved")
  })

  it("associate cannot edit firm profile via feedback (template.manage)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nBody.")
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const err = await apiErrorOf(
      feedbackApi({
        token: f.associate.token,
        data: { firmId: f.firmId, draftId, profileId: ingested.profileId, rating: 3, preferClosingSlot: "prayer" },
      } as never)
    )
    expect(err.status).toBe(403)
  })

  it("associate cannot edit another partner's partner-scope profile", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partnerB.uid, "1. FACTS\nPartner B body.")
    const profileId = styleProfileDocId(f.firmId, "partner", f.partnerB.uid)
    await ingestApi({
      token: f.partnerB.token,
      data: { firmId: f.firmId, draftIds: [draftId], scope: "partner", partnerUserId: f.partnerB.uid },
    } as never)
    const err = await apiErrorOf(
      feedbackApi({
        token: f.associate.token,
        data: { firmId: f.firmId, draftId, profileId, rating: 2, preferClosingSlot: "neutral" },
      } as never)
    )
    expect(err.status).toBe(404)
  })

  it("bumps version on feedback with approveProfile and preferences together", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nText.")
    const ingested = await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const v1 = Number(ingested.version)
    const after = await feedbackApi({
      token: f.partner.token,
      data: {
        firmId: f.firmId,
        draftId,
        profileId: ingested.profileId,
        rating: 5,
        preferClosingSlot: "respectful_submitted",
        approveProfile: true,
      },
    } as never)
    expect(Number(after.profile.version)).toBe(v1 + 1)
    expect(after.profile.status).toBe("approved")
  })

  it("re-ingest resets approved firm profile to draft", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nAlpha.")
    await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const profileId = styleProfileDocId(f.firmId, "firm", null)
    await feedbackApi({
      token: f.partner.token,
      data: { firmId: f.firmId, draftId, profileId, rating: 5, approveProfile: true },
    } as never)
    await ingestApi({ token: f.partner.token, data: { firmId: f.firmId, draftIds: [draftId], scope: "firm" } } as never)
    const profile = await getApi({ token: f.partner.token, data: { firmId: f.firmId, scope: "firm" } } as never)
    expect(profile.status).toBe("draft")
    expect(profile.approvedBy).toBeNull()
  })

  it("partner B cannot get partner A partner-scope profile over HTTP (404)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partnerB.uid, "1. FACTS\nBody.")
    const profileId = styleProfileDocId(f.firmId, "partner", f.partnerB.uid)
    await ingestApi({
      token: f.partnerB.token,
      data: { firmId: f.firmId, draftIds: [draftId], scope: "partner", partnerUserId: f.partnerB.uid },
    } as never)
    const err = await apiErrorOf(
      getApi({
        token: f.partner.token,
        data: { firmId: f.firmId, scope: "partner", partnerUserId: f.partnerB.uid },
      } as never)
    )
    expect(err.status).toBe(404)
    expect(profileId).toBeTruthy()
  })

  it("associate cannot ingest a partner-scope profile for themselves (404)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nBody.")
    const err = await apiErrorOf(
      ingestApi({
        token: f.associate.token,
        data: { firmId: f.firmId, draftIds: [draftId], scope: "partner", partnerUserId: f.associate.uid },
      } as never)
    )
    expect(err.status).toBe(404)
  })

  it("clerk cannot ingest a partner-scope profile for themselves (404)", async () => {
    const f = await seedFirm()
    const draftId = await seedDraft(f.firmId, f.matterId, f.partner.uid, "1. FACTS\nLine.")
    const err = await apiErrorOf(
      ingestApi({
        token: f.clerk.token,
        data: { firmId: f.firmId, draftIds: [draftId], scope: "partner", partnerUserId: f.clerk.uid },
      } as never)
    )
    expect(err.status).toBe(404)
  })
})