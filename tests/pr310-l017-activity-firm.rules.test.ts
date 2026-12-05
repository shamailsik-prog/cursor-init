/**
 * PR310-L-017: a null-matter workflow_ops_activity row follows the named
 * document only when that document belongs to the row's firm. A row that
 * names another firm's loose document must not read as loose-vault.
 * A same-firm loose document stays readable by a cleared clerk.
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
const FIRM = "firmA"
const OTHER = "firmB"

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "sikander-pr310-l017",
    firestore: { rules: RULES },
  })
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "documents", "dOwnLoose"), {
      firmId: FIRM,
      matterId: null,
      classification: "confidential",
    })
    await setDoc(doc(db, "documents", "dOtherLoose"), {
      firmId: OTHER,
      matterId: null,
      classification: "confidential",
    })
    const activity = (id: string, documentId: string) =>
      setDoc(doc(db, "workflow_ops_activity", id), {
        id,
        firmId: FIRM,
        source: "workflow_event",
        action: "status_transition",
        actorId: "clerkOwn",
        classification: "confidential",
        matterId: null,
        documentId,
        followUpId: null,
        queueType: null,
        status: "processing",
        detail: "synthetic",
        tags: ["workflow"],
        createdAt: 1,
      })
    await activity("act-own-loose", "dOwnLoose")
    await activity("act-other-loose", "dOtherLoose")
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

async function authed(uid: string, role: string) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), "users", uid),
      { firmId: FIRM, role, clearanceLevel: "confidential", active: true },
      { merge: true }
    )
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as {
    sign_in_provider: "password"
  }
  return testEnv.authenticatedContext(uid, { firmId: FIRM, role, clearanceLevel: "confidential", firebase }).firestore()
}

describe("L-017 activity rows follow only the same firm's document", () => {
  it("lets a cleared clerk read a null-matter row that names the firm's own loose document", async () => {
    const clerk = await authed("clerkOwn", "clerk")
    await assertSucceeds(getDoc(doc(clerk, "workflow_ops_activity/act-own-loose")))
  })

  it("denies a null-matter row that names another firm's loose document", async () => {
    for (const [uid, role] of [
      ["clerkForeign", "clerk"],
      ["partnerForeign", "partner"],
    ] as const) {
      const db = await authed(uid, role)
      await assertFails(getDoc(doc(db, "workflow_ops_activity/act-other-loose")))
    }
  })
})
