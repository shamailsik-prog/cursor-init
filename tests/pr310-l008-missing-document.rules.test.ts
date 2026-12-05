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
    await copy("workflow_ops_activity", "actGone", "dGone", { id: "actGone" })
    await copy("document_versions", "verGone", "dGone", { version: 1, storagePath: "mem://g", createdBy: "x" })
    await copy("jobs", "jobGone", "dGone", { jobType: "ocr", idempotencyKey: "g" })
    await copy("ocr_texts", "ocrGone", "dGone", { text: "synthetic" })
    await copy("jobs", "jobLoose", "dLoose", { jobType: "ocr", idempotencyKey: "live" })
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
      "workflow_ops_activity/actGone",
      "document_versions/verGone",
      "jobs/jobGone",
      "ocr_texts/ocrGone",
    ]) {
      await assertFails(getDoc(doc(clerk, path)))
    }
  })

  it("still allows a clerk to read a copy of a live loose document", async () => {
    const clerk = await authed("clerkLive", "clerk", "confidential")
    await assertSucceeds(getDoc(doc(clerk, "jobs/jobLoose")))
  })
})
