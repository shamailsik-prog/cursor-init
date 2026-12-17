/**
 * Module 18 research notes: tenant isolation and clearance on reads.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("research note rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-research-notes",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "author"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "research_notes", "note-a"), {
        firmId: "firm-a",
        proposition: "Bail test",
        classification: "confidential",
        createdBy: "author",
        matterIds: [],
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("allows the author in-firm and denies cross-firm reads", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    const other = env.authenticatedContext("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertSucceeds(getDoc(doc(author, "research_notes", "note-a")))
    await assertFails(getDoc(doc(other, "research_notes", "note-a")))
  })
})