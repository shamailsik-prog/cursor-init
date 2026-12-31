/**
 * Module 32: source collections remain tenant-isolated (no new storage).
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { collection, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

function claims(firmId: string, role: string, clearanceLevel: string) {
  return { firmId, role, clearanceLevel }
}

describe("internal discovery source collection rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-internal-discovery",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner-a"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "partner-b"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-a"), { firmId: "firm-a", classification: "confidential", title: "A" })
      await setDoc(doc(db, "matter_members", "matter-a_partner-a"), { firmId: "firm-a", matterId: "matter-a", userId: "partner-a" })
      await setDoc(doc(db, "research_notes", "note-a"), {
        firmId: "firm-a",
        proposition: "Firm A bail note",
        matterIds: ["matter-a"],
        classification: "confidential",
        maxCitationClassification: "confidential",
        status: "active",
        createdBy: "partner-a",
      })
      await setDoc(doc(db, "research_notes", "note-b"), {
        firmId: "firm-b",
        proposition: "Firm B secret",
        matterIds: [],
        classification: "confidential",
        status: "active",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("denies cross-firm get on research_notes", async () => {
    const insider = env.authenticatedContext("partner-a", claims("firm-a", "partner", "privileged-restricted")).firestore()
    const outsider = env.authenticatedContext("partner-b", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(insider, "research_notes", "note-a")))
    await assertFails(getDoc(doc(outsider, "research_notes", "note-a")))
  })

  it("denies unconstrained list of research_notes", async () => {
    const insider = env.authenticatedContext("partner-a", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDocs(collection(insider, "research_notes")))
  })

  it("denies firm-scoped list when another firm equality is used", async () => {
    const insider = env.authenticatedContext("partner-a", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDocs(query(collection(insider, "research_notes"), where("firmId", "==", "firm-b"))))
  })
})