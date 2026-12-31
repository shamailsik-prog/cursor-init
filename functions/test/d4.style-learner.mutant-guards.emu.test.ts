/**
 * ME Module 15 — guards that must fail when a matching mutant is applied (ME probes use line-anchored sed).
 */
import { createHash } from "node:crypto"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminAuth, adminDb } from "../src/admin"
import { styleProfileDocId } from "../src/d4/styleLearner/ids"
import { apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const ingestApi = viaApi<{ classification: string; profileId: string }>("ingestStyleCorpus")
const feedbackApi = viaApi<{ profile: { classification: string } }>("recordDraftFeedback")

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")

describe.skipIf(!EMULATORS)("Module 15 mutant guards", () => {
  it("mutant M2 guard: unknown draft classification fails closed on ingest", async () => {
    const firmId = uniq("m2")
    const matterId = uniq("m2m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M2", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "confidential" })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({
        firmId,
        draftId,
        matterId,
        version: 1,
        body: "1. FACTS\nx",
        bodySha256: sha("1. FACTS\nx"),
        kind: "autosave",
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
      })
    await adminDb().collection("drafts").doc(draftId).update({ classification: FieldValue.delete() })
    const err = await apiErrorOf(ingestApi({ token: partner.token, data: { firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(err.status).toBe(404)
  })

  it("mutant M3 guard: ingest never lowers stored classification", async () => {
    const firmId = uniq("m3")
    const matterId = uniq("m3m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M3", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "confidential" })
    const profileId = styleProfileDocId(firmId, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "firm",
      partnerUserId: null,
      classification: "privileged",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    const body = "1. FACTS\npublic-ish."
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha(body),
        approvedVersion: 1,
        approvedBodySha256: sha(body),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({
        firmId,
        draftId,
        matterId,
        version: 1,
        body,
        bodySha256: sha(body),
        kind: "autosave",
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        classification: "confidential",
      })
    const out = await ingestApi({ token: partner.token, data: { firmId, draftIds: [draftId], scope: "firm" } } as never)
    expect(out.classification).toBe("privileged")
  })

  it("mutant M4 guard: ingest rejects when prior profile is above caller clearance", async () => {
    const firmId = uniq("m4")
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const matterId = uniq("m4m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M4", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "confidential" })
    const profileId = styleProfileDocId(firmId, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "firm",
      classification: "privileged-restricted",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    const body = "1. FACTS\nLine."
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha(body),
        approvedVersion: 1,
        approvedBodySha256: sha(body),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body, bodySha256: sha(body), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "confidential" })
  await adminAuth().setCustomUserClaims(partner.uid, { firmId, role: "partner", clearanceLevel: "confidential" })
    const lowered = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const tok = (await lowered.json()) as { idToken: string }
    const err = await apiErrorOf(ingestApi({ token: tok.idToken, data: { firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(err.status).toBe(404)
  })

  it("mutant M6 guard: feedback rejects profile rows for another firm", async () => {
    const firmA = uniq("fa")
    const firmB = uniq("fb")
    const matterB = uniq("mb")
    await adminDb().collection("firms").doc(firmA).set({ name: "A", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb().collection("firms").doc(firmB).set({ name: "B", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterB)
      .set({ firmId: firmB, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partnerB = await mintIdToken({ firmId: firmB, role: "partner", clearanceLevel: "confidential" })
    await adminDb().collection("matter_members").doc(`${matterB}_${partnerB.uid}`).set({ firmId: firmB, matterId: matterB, userId: partnerB.uid, classification: "confidential" })
    const foreignId = styleProfileDocId(firmA, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(foreignId).set({
      firmId: firmA,
      scope: "firm",
      classification: "confidential",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId: firmB,
        matterId: matterB,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partnerB.uid,
        approvedAt: Timestamp.now(),
        createdBy: partnerB.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId: firmB, draftId, matterId: matterB, version: 1, body: "1. FACTS\nx", bodySha256: sha("1. FACTS\nx"), kind: "autosave", createdBy: partnerB.uid, createdAt: Timestamp.now(), classification: "confidential" })
    const err = await apiErrorOf(
      feedbackApi({ token: partnerB.token, data: { firmId: firmB, draftId, profileId: foreignId, rating: 3, preferClosingSlot: "neutral" } } as never)
    )
    expect(err.status).toBe(404)
  })

  it("mutant M7 guard: clerk cannot ingest firm corpus without template.manage", async () => {
    const firmId = uniq("m7")
    const matterId = uniq("m7m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M7", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
    const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "confidential" })
    for (const m of [partner, clerk]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({ firmId, matterId, userId: m.uid, classification: "confidential" })
    }
    const draftId = uniq("draft")
    const body = "1. FACTS\nx"
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha(body),
        approvedVersion: 1,
        approvedBodySha256: sha(body),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body, bodySha256: sha(body), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "confidential" })
    const err = await apiErrorOf(ingestApi({ token: clerk.token, data: { firmId, draftIds: [draftId], scope: "firm" } } as never))
    expect(err.status).toBe(403)
  })

  it("mutant M8 guard: feedback denied above profile clearance", async () => {
    const firmId = uniq("m8")
    const matterId = uniq("m8m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M8", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "confidential" })
    const profileId = styleProfileDocId(firmId, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "firm",
      classification: "privileged",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body: "1. FACTS\nx", bodySha256: sha("1. FACTS\nx"), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "confidential" })
    await adminDb().collection("users").doc(partner.uid).update({ clearanceLevel: "confidential" })
    await adminAuth().setCustomUserClaims(partner.uid, { firmId, role: "partner", clearanceLevel: "confidential" })
    const lowered = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const tok = (await lowered.json()) as { idToken: string }
    const err = await apiErrorOf(
      feedbackApi({ token: tok.idToken, data: { firmId, draftId, profileId, rating: 3, preferClosingSlot: "neutral" } } as never)
    )
    expect(err.status).toBe(404)
  })

  it("mutant M9 guard: feedback raises classification to max of draft and profile", async () => {
    const firmId = uniq("m9")
    const matterId = uniq("m9m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M9", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "privileged", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "privileged" })
    const profileId = styleProfileDocId(firmId, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "firm",
      classification: "confidential",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "privileged",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body: "1. FACTS\nx", bodySha256: sha("1. FACTS\nx"), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "privileged" })
    const out = await feedbackApi({ token: partner.token, data: { firmId, draftId, profileId, rating: 4, preferClosingSlot: "neutral" } } as never)
    expect(out.profile.classification).toBe("privileged")
  })

  it("mutant M7 guard: clerk cannot edit their own partner-scope profile", async () => {
    const firmId = uniq("m7b")
    const matterId = uniq("m7bm")
    await adminDb().collection("firms").doc(firmId).set({ name: "M7b", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
    const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "confidential" })
    for (const m of [partner, clerk]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({ firmId, matterId, userId: m.uid, classification: "confidential" })
    }
    const profileId = styleProfileDocId(firmId, "partner", clerk.uid)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "partner",
      partnerUserId: clerk.uid,
      classification: "confidential",
      status: "draft",
      version: 1,
      sourceDraftCount: 0,
      features: { headingOrder: [], lengths: { paragraphCount: 0, sentenceCount: 0, avgParagraphWords: 0, avgSentenceWords: 0, medianParagraphWords: 0, medianSentenceWords: 0 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: [], closingSlots: [] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "confidential",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body: "1. FACTS\nx", bodySha256: sha("1. FACTS\nx"), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "confidential" })
    const err = await apiErrorOf(
      feedbackApi({ token: clerk.token, data: { firmId, draftId, profileId, rating: 3, preferClosingSlot: "neutral" } } as never)
    )
    expect(err.status).toBe(404)
  })

  it("mutant M10 guard: ingest does not downgrade classification to public", async () => {
    const firmId = uniq("m10")
    const matterId = uniq("m10m")
    await adminDb().collection("firms").doc(firmId).set({ name: "M10", plan: "internal", rateLimits: { general: 100, p1: 100 } })
    await adminDb()
      .collection("matters")
      .doc(matterId)
      .set({ firmId, classification: "confidential", title: "T", stage: "pre_filing", status: "open", courtId: "SHC", createdAt: Timestamp.now() })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "confidential" })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid, classification: "confidential" })
    const profileId = styleProfileDocId(firmId, "firm", null)
    await adminDb().collection("firm_style_profiles").doc(profileId).set({
      firmId,
      scope: "firm",
      classification: "confidential",
      status: "draft",
      version: 1,
      sourceDraftCount: 1,
      features: { headingOrder: ["facts"], lengths: { paragraphCount: 1, sentenceCount: 1, avgParagraphWords: 1, avgSentenceWords: 1, medianParagraphWords: 1, medianSentenceWords: 1 }, numbering: { styles: [], counts: {} }, openClose: { openingSlots: ["neutral"], closingSlots: ["neutral"] } },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
    const draftId = uniq("draft")
    await adminDb()
      .collection("drafts")
      .doc(draftId)
      .set({
        firmId,
        matterId,
        documentTypeId: "bail_application",
        title: "x",
        classification: "public",
        status: "approved",
        currentVersion: 1,
        currentBodySha256: sha("1. FACTS\nx"),
        approvedVersion: 1,
        approvedBodySha256: sha("1. FACTS\nx"),
        approvedBy: partner.uid,
        approvedAt: Timestamp.now(),
        createdBy: partner.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      })
    await adminDb()
      .collection("draft_versions")
      .doc(`${draftId}_1`)
      .set({ firmId, draftId, matterId, version: 1, body: "1. FACTS\nx", bodySha256: sha("1. FACTS\nx"), kind: "autosave", createdBy: partner.uid, createdAt: Timestamp.now(), classification: "public" })
    const out = await ingestApi({ token: partner.token, data: { firmId, draftIds: [draftId], scope: "firm" } } as never)
    expect(out.classification).toBe("confidential")
  })
})