import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { doc, getDoc, getDocs, collection, setDoc } from "firebase/firestore"

let testEnv: RulesTestEnvironment

const RULES = readFileSync("firestore.rules", "utf8")

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "sikander-e2e-api-002-rules",
    firestore: { rules: RULES },
  })
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", "m1"), {
      firmId: "firmA",
      title: "E2E-API-002",
      classification: "internal",
    })
    await setDoc(doc(db, "matter_members", "m1_partnerA"), {
      firmId: "firmA",
      matterId: "m1",
      userId: "partnerA",
    })
    await setDoc(doc(db, "matter_members", "m1_assocLow"), {
      firmId: "firmA",
      matterId: "m1",
      userId: "assocLow",
    })
    await setDoc(doc(db, "matter_members", "m1_internA"), {
      firmId: "firmA",
      matterId: "m1",
      userId: "internA",
    })
    await setDoc(doc(db, "documents", "doc1"), {
      firmId: "firmA",
      matterId: "m1",
      classification: "internal",
    })
    await setDoc(doc(db, "documents", "docPriv"), {
      firmId: "firmA",
      matterId: "m1",
      classification: "privileged",
    })
    await setDoc(doc(db, "documents", "loose1"), {
      firmId: "firmA",
      matterId: null,
      classification: "confidential",
    })
    const workflow = {
      firmId: "firmA",
      status: "queued",
      reviewerId: null,
      updatedAt: 1,
      version: 0,
    }
    await setDoc(doc(db, "document_workflow", "doc1"), {
      ...workflow,
      documentId: "doc1",
      matterId: "m1",
    })
    await setDoc(doc(db, "document_workflow", "docPriv"), {
      ...workflow,
      documentId: "docPriv",
      matterId: "m1",
    })
    await setDoc(doc(db, "document_workflow", "loose1"), {
      ...workflow,
      documentId: "loose1",
      matterId: null,
    })
    await setDoc(doc(db, "workflow_events", "ev1"), {
      id: "ev1",
      documentId: "doc1",
      firmId: "firmA",
      matterId: "m1",
      actorId: "partnerA",
      action: "status_transition",
      status: "processing",
      classification: "internal",
      at: 1,
    })
    await setDoc(doc(db, "workflow_events", "evPriv"), {
      id: "evPriv",
      documentId: "docPriv",
      firmId: "firmA",
      matterId: "m1",
      actorId: "partnerA",
      action: "status_transition",
      status: "processing",
      classification: "privileged",
      at: 1,
    })
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

async function authed(uid: string, claims: Record<string, string>) {
  const record: Record<string, unknown> = { active: true }
  for (const key of ["firmId", "role", "clearanceLevel"]) {
    if (claims[key] !== undefined) record[key] = claims[key]
  }
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", uid), record, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as {
    sign_in_provider: "password"
  }
  return testEnv.authenticatedContext(uid, { ...claims, firebase }).firestore()
}

describe("E2E-API-002 document workflow rules", () => {
  it("lets a cleared matter member read the workflow row and denies everyone else", async () => {
    const partner = await authed("partnerA", {
      firmId: "firmA",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await assertSucceeds(getDoc(doc(partner, "document_workflow", "doc1")))
    await assertSucceeds(getDoc(doc(partner, "workflow_events", "ev1")))

    const low = await authed("assocLow", {
      firmId: "firmA",
      role: "associate",
      clearanceLevel: "internal",
    })
    await assertSucceeds(getDoc(doc(low, "document_workflow", "doc1")))
    await assertFails(getDoc(doc(low, "document_workflow", "docPriv")))
    await assertFails(getDoc(doc(low, "workflow_events", "evPriv")))

    const outsider = await authed("outsider", {
      firmId: "firmA",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await assertFails(getDoc(doc(outsider, "document_workflow", "doc1")))

    const otherFirm = await authed("firmB-partner", {
      firmId: "firmB",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await assertFails(getDoc(doc(otherFirm, "document_workflow", "doc1")))
  })

  it("keeps the loose vault to clerk and partner, and denies client writes and lists", async () => {
    const partner = await authed("partnerA", {
      firmId: "firmA",
      role: "partner",
      clearanceLevel: "privileged-restricted",
    })
    await assertSucceeds(getDoc(doc(partner, "document_workflow", "loose1")))
    await assertFails(getDocs(collection(partner, "document_workflow")))
    await assertFails(
      setDoc(doc(partner, "document_workflow", "doc1"), {
        firmId: "firmA",
        documentId: "doc1",
        matterId: "m1",
        status: "complete",
        version: 2,
      })
    )

    const clerk = await authed("clerkA", {
      firmId: "firmA",
      role: "clerk",
      clearanceLevel: "confidential",
    })
    await assertSucceeds(getDoc(doc(clerk, "document_workflow", "loose1")))
    await assertFails(getDoc(doc(clerk, "document_workflow", "doc1")))

    const intern = await authed("internA", {
      firmId: "firmA",
      role: "intern",
      clearanceLevel: "confidential",
    })
    await assertSucceeds(getDoc(doc(intern, "document_workflow", "doc1")))
    await assertFails(getDoc(doc(intern, "document_workflow", "loose1")))

    const associate = await authed("assocLow", {
      firmId: "firmA",
      role: "associate",
      clearanceLevel: "internal",
    })
    await assertFails(getDoc(doc(associate, "document_workflow", "loose1")))
  })
})
