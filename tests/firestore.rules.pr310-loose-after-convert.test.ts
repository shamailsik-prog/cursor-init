/**
 * PR310-L-001: after a loose document is bound to a matter, a copy that still
 * says matterId null follows documents/{id}.matterId. A same-firm non-member
 * is denied, a cleared member is allowed, and a tombstone is denied.
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")
const F = "firmA"

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "sikander-pr310-loose-after-convert",
    firestore: { rules: RULES },
  })
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", "mLive"), { firmId: F, title: "live", classification: "confidential" })
    await setDoc(doc(db, "matters", "mTomb"), { firmId: F, title: "tomb", classification: "confidential" })
    await setDoc(doc(db, "matters", "mPriv"), { firmId: F, title: "priv", classification: "privileged" })
    for (const [matter, uid] of [
      ["mLive", "partnerMember"],
      ["mTomb", "partnerMember"],
      ["mPriv", "partnerMember"],
      ["mLive", "clerkMember"],
      ["mPriv", "clerkMember"],
    ] as const) {
      await setDoc(doc(db, "matter_members", `${matter}_${uid}`), { firmId: F, matterId: matter, userId: uid })
    }
    await setDoc(doc(db, "matter_tombstones", "mTomb"), { firmId: F, matterId: "mTomb" })
    const document = (id: string, matterId: string | null, classification: string) =>
      setDoc(doc(db, "documents", id), { firmId: F, matterId, classification })
    await document("dLive", "mLive", "confidential")
    await document("dTomb", "mTomb", "confidential")
    await document("dPriv", "mPriv", "privileged")
    await document("dLoose", null, "confidential")
    const copy = (collectionName: string, id: string, documentId: string, extra: Record<string, unknown> = {}) =>
      setDoc(doc(db, collectionName, id), {
        firmId: F,
        matterId: null,
        documentId,
        classification: "confidential",
        ...extra,
      })
    await copy("document_workflow", "dLive", "dLive", { status: "processing", reviewerId: "partnerMember", version: 1, updatedAt: 1 })
    await copy("document_workflow", "dTomb", "dTomb", { status: "processing", reviewerId: null, version: 1, updatedAt: 1 })
    await copy("document_workflow", "dPriv", "dPriv", { status: "processing", reviewerId: null, version: 1, updatedAt: 1, classification: "privileged" })
    await copy("document_workflow", "dLoose", "dLoose", { status: "processing", reviewerId: null, version: 1, updatedAt: 1 })
    await copy("workflow_events", "evLive", "dLive", { actorId: "partnerMember", action: "status_transition", status: "processing", reason: "strategy", at: 1 })
    await copy("workflow_events", "evTomb", "dTomb", { actorId: "partnerMember", action: "status_transition", status: "processing", at: 1 })
    await copy("workflow_events", "evPriv", "dPriv", { actorId: "partnerMember", action: "status_transition", status: "processing", classification: "privileged", at: 1 })
    await copy("workflow_ops_activity", "actLive", "dLive", { id: "actLive" })
    await copy("workflow_ops_activity", "actTomb", "dTomb", { id: "actTomb" })
    await copy("document_versions", "verLive", "dLive", { version: 1, storagePath: "mem://v", createdBy: "partnerMember" })
    await copy("document_versions", "verTomb", "dTomb", { version: 1, storagePath: "mem://t", createdBy: "partnerMember" })
    await copy("jobs", "jobLive", "dLive", { jobType: "ocr", idempotencyKey: "k" })
    await copy("jobs", "jobTomb", "dTomb", { jobType: "ocr", idempotencyKey: "t" })
    await copy("ocr_texts", "ocrLive", "dLive", { text: "synthetic" })
    await copy("ocr_texts", "ocrTomb", "dTomb", { text: "synthetic" })
    await copy("evidence_items", "evItem", "dLive")
    await copy("evidence_items", "evItemTomb", "dTomb")
    await copy("custody_events", "cusLive", "dLive")
    await setDoc(doc(db, "evidence_items", "evNull"), { firmId: F, matterId: null, classification: "confidential" })
    await setDoc(doc(db, "committee_outputs", "outLive"), {
      firmId: F,
      matterId: null,
      classification: "confidential",
      documentIds: ["dLive"],
    })
    await setDoc(doc(db, "committee_outputs", "outTomb"), {
      firmId: F,
      matterId: null,
      classification: "confidential",
      documentIds: ["dTomb"],
    })
    await setDoc(doc(db, "committee_outputs", "outFirm"), {
      firmId: F,
      matterId: null,
      classification: "confidential",
      documentIds: [],
    })
    await setDoc(doc(db, "audit_log", "audLoose"), {
      firmId: F,
      matterId: null,
      action: "loose_vault.convert",
      actorId: "partnerMember",
      target: "documents/dLive",
      classification: "confidential",
      at: 1,
    })
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

async function authed(uid: string, role: string, clearanceLevel: string) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", uid), { firmId: F, role, clearanceLevel, active: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as {
    sign_in_provider: "password"
  }
  return testEnv.authenticatedContext(uid, { firmId: F, role, clearanceLevel, firebase }).firestore()
}

describe("PR310 loose-vault branches after convert", () => {
  it("denies a same-firm non-member, allows a cleared member, and denies a tombstone", async () => {
    const member = await authed("partnerMember", "partner", "privileged-restricted")
    const outsider = await authed("partnerOut", "partner", "confidential")
    const clerk = await authed("clerkOut", "clerk", "confidential")
    const paths = [
      "documents/dLive",
      "document_workflow/dLive",
      "workflow_events/evLive",
      "workflow_ops_activity/actLive",
      "document_versions/verLive",
      "jobs/jobLive",
      "ocr_texts/ocrLive",
      "evidence_items/evItem",
      "custody_events/cusLive",
      "committee_outputs/outLive",
    ]
    for (const path of paths) {
      await assertSucceeds(getDoc(doc(member, path)))
      await assertFails(getDoc(doc(outsider, path)))
      await assertFails(getDoc(doc(clerk, path)))
    }
    for (const path of [
      "documents/dTomb",
      "document_workflow/dTomb",
      "workflow_events/evTomb",
      "workflow_ops_activity/actTomb",
      "document_versions/verTomb",
      "jobs/jobTomb",
      "ocr_texts/ocrTomb",
      "evidence_items/evItemTomb",
      "committee_outputs/outTomb",
    ]) {
      await assertFails(getDoc(doc(member, path)))
    }
  })

  it("denies a confidential reader of a privileged matter even as a member would be required", async () => {
    const low = await authed("clerkMember", "clerk", "confidential")
    await assertFails(getDoc(doc(low, "document_workflow", "dPriv")))
    await assertFails(getDoc(doc(low, "workflow_events", "evPriv")))
    const member = await authed("partnerMember", "partner", "privileged-restricted")
    await assertSucceeds(getDoc(doc(member, "document_workflow", "dPriv")))
  })

  it("keeps a document that is still loose on the loose-vault rule", async () => {
    const clerk = await authed("clerkOut", "clerk", "confidential")
    await assertSucceeds(getDoc(doc(clerk, "documents", "dLoose")))
    await assertSucceeds(getDoc(doc(clerk, "document_workflow", "dLoose")))
  })

  it("denies a client create into a tombstoned matter and allows one into a live matter", async () => {
    const member = await authed("partnerMember", "partner", "privileged-restricted")
    const outsider = await authed("partnerOut", "partner", "privileged-restricted")
    const row = { firmId: F, classification: "privileged", sourceChannel: "web" }
    await assertSucceeds(setDoc(doc(member, "documents", "createdLive"), { ...row, matterId: "mLive" }))
    await assertFails(setDoc(doc(member, "documents", "createdTomb"), { ...row, matterId: "mTomb" }))
    await assertFails(setDoc(doc(outsider, "documents", "createdOut"), { ...row, matterId: "mLive" }))
  })

  it("does not treat a null evidence matterId as loose vault", async () => {
    const partner = await authed("partnerOut", "partner", "privileged-restricted")
    await assertFails(getDoc(doc(partner, "evidence_items", "evNull")))
  })

  it("keeps audit_log partner-wide and denies a clerk", async () => {
    const partner = await authed("partnerOut", "partner", "confidential")
    const clerk = await authed("clerkOut", "clerk", "confidential")
    await assertSucceeds(getDoc(doc(partner, "audit_log", "audLoose")))
    await assertFails(getDoc(doc(clerk, "audit_log", "audLoose")))
  })

  it("keeps a firm-level committee output readable without a document", async () => {
    const clerk = await authed("clerkOut", "clerk", "confidential")
    await assertSucceeds(getDoc(doc(clerk, "committee_outputs", "outFirm")))
  })
})
