/**
 * PR310-L-008: a copy with matterId null that names a missing document is denied.
 * A live loose document still follows the loose-vault rule.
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
    projectId: "sikander-pr310-missing-doc",
    firestore: { rules: RULES },
  })
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "documents", "dLoose"), {
      firmId: F,
      matterId: null,
      classification: "confidential",
    })
    const copy = (collectionName: string, id: string, documentId: string, extra: Record<string, unknown> = {}) =>
      setDoc(doc(db, collectionName, id), {
        firmId: F,
        matterId: null,
        documentId,
        classification: "confidential",
        ...extra,
      })
    await copy("document_workflow", "dGone", "dGone", { status: "processing", reviewerId: null, version: 1, updatedAt: 1 })
    await copy("workflow_events", "evGone", "dGone", { actorId: "x", action: "status_transition", status: "processing", at: 1 })
    await copy("workflow_ops_activity", "ops:workflow_transition:wft_gone", "dGone", {
      id: "ops:workflow_transition:wft_gone",
      source: "workflow_transition",
      action: "status_transition",
      queueType: null,
      actorId: "x",
      status: "processing",
    })
    await copy("document_versions", "verGone", "dGone", { version: 1, storagePath: "mem://g", createdBy: "x" })
    await copy("jobs", "jobGone", "dGone", { jobType: "ocr", idempotencyKey: "g" })
    await copy("ocr_texts", "ocrGone", "dGone", { text: "synthetic" })
    await copy("jobs", "jobLoose", "dLoose", { jobType: "ocr", idempotencyKey: "live" })
    await setDoc(doc(db, "matters", "m1"), { firmId: F, classification: "internal", title: "live" })
    await setDoc(doc(db, "matter_members", "m1_partnerMember"), {
      firmId: F,
      matterId: "m1",
      userId: "partnerMember",
    })
    await setDoc(doc(db, "documents", "dLive"), { firmId: F, matterId: "m1", classification: "confidential" })
    const ack = (id: string, queueType: "workflow" | "follow_up", item: string, extra: Record<string, unknown> = {}) =>
      setDoc(doc(db, "workflow_ops_activity", id), {
        id,
        firmId: F,
        source: "court_ops",
        action: "court_ops_acknowledge",
        actorId: "x",
        classification: "confidential",
        matterId: null,
        documentId: queueType === "workflow" ? item : null,
        followUpId: queueType === "follow_up" ? item : null,
        queueType,
        status: "acknowledged",
        detail: "synthetic",
        tags: ["court"],
        createdAt: 1,
        ...extra,
      })
    await ack(`ops:court_ops:ack:${F}:workflow:dGone`, "workflow", "dGone")
    await ack(`ops:court_ops:ack:${F}:follow_up:fu_gone`, "follow_up", "fu_gone")
    await setDoc(doc(db, "workflow_ops_activity", "ops:workflow_event:wfe_gone"), {
      id: "ops:workflow_event:wfe_gone",
      firmId: F,
      source: "workflow_event",
      action: "workflow_transition",
      actorId: "x",
      classification: "confidential",
      matterId: null,
      documentId: "dGone",
      followUpId: null,
      queueType: null,
      status: "processing",
      detail: "synthetic",
      tags: ["workflow"],
      createdAt: 1,
    })
    await ack(`ops:court_ops:ack:${F}:workflow:dLive`, "workflow", "dLive")
    await setDoc(doc(db, "workflow_ops_activity", "ops:workflow_event:wfe_live"), {
      id: "ops:workflow_event:wfe_live",
      firmId: F,
      source: "workflow_event",
      action: "workflow_transition",
      actorId: "partnerMember",
      classification: "confidential",
      matterId: null,
      documentId: "dLive",
      followUpId: null,
      queueType: null,
      status: "processing",
      detail: "synthetic",
      tags: ["workflow"],
      createdAt: 1,
    })
    await ack(`ops:court_ops:ack:${F}:follow_up:fu_live`, "follow_up", "fu_live", { matterId: "m1" })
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

describe("L-008 missing document is not a loose-vault row", () => {
  it("denies a same-firm clerk when the named document is gone", async () => {
    const clerk = await authed("clerkOut", "clerk", "confidential")
    for (const path of [
      "document_workflow/dGone",
      "workflow_events/evGone",
      "workflow_ops_activity/ops:workflow_transition:wft_gone",
      "document_versions/verGone",
      "jobs/jobGone",
      "ocr_texts/ocrGone",
    ]) {
      await assertFails(getDoc(doc(clerk, path)))
    }
  })

  it("denies a same-firm non-member a deleted-document activity copy", async () => {
    const partner = await authed("partnerOut", "partner", "confidential")
    await assertFails(getDoc(doc(partner, "workflow_ops_activity/ops:workflow_transition:wft_gone")))
  })

  it("denies a non-member a workflow ack of a missing document", async () => {
    for (const [uid, role] of [
      ["partnerAck", "partner"],
      ["assocAck", "associate"],
    ] as const) {
      const db = await authed(uid, role, "confidential")
      await assertFails(getDoc(doc(db, "workflow_ops_activity", `ops:court_ops:ack:${F}:workflow:dGone`)))
    }
  })

  it("denies a non-member a workflow_event copy of a missing document", async () => {
    for (const [uid, role] of [
      ["partnerEvt", "partner"],
      ["assocEvt", "associate"],
    ] as const) {
      const db = await authed(uid, role, "confidential")
      await assertFails(getDoc(doc(db, "workflow_ops_activity", "ops:workflow_event:wfe_gone")))
    }
  })

  it("denies a non-member a follow_up ack with a null matterId", async () => {
    for (const [uid, role] of [
      ["partnerFu", "partner"],
      ["assocFu", "associate"],
    ] as const) {
      const db = await authed(uid, role, "confidential")
      await assertFails(getDoc(doc(db, "workflow_ops_activity", `ops:court_ops:ack:${F}:follow_up:fu_gone`)))
    }
  })

  it("lets a member read a live document through a workflow ack, an event copy, and a bound follow_up ack", async () => {
    const member = await authed("partnerMember", "partner", "confidential")
    await assertSucceeds(getDoc(doc(member, "workflow_ops_activity", `ops:court_ops:ack:${F}:workflow:dLive`)))
    await assertSucceeds(getDoc(doc(member, "workflow_ops_activity", "ops:workflow_event:wfe_live")))
    await assertSucceeds(getDoc(doc(member, "workflow_ops_activity", `ops:court_ops:ack:${F}:follow_up:fu_live`)))
  })

  it("still allows a clerk to read a copy of a live loose document", async () => {
    const clerk = await authed("clerkLive", "clerk", "confidential")
    await assertSucceeds(getDoc(doc(clerk, "jobs/jobLoose")))
  })
})
