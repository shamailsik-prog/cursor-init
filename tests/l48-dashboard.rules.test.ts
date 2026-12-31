/**
 * L4.8 stores nothing. Existing source collections stay tenant-isolated.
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

describe("L4.8 dashboard source collection rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-l48-dashboard",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "assoc"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "other"), {
        firmId: "firm-b",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "client"), {
        firmId: "firm-a",
        role: "client",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_assoc"), { firmId: "firm-a", matterId: "matter-1", userId: "assoc" })
      await setDoc(doc(db, "court_appearances", "app-a"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        briefHolderId: "assoc",
      })
      await setDoc(doc(db, "court_appearances", "app-b"), {
        firmId: "firm-b",
        matterId: "matter-b",
        classification: "confidential",
        briefHolderId: "other",
      })
      await setDoc(doc(db, "follow_ups", "fu-a"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        status: "open",
        dueOn: "2026-12-31",
      })
      await setDoc(doc(db, "drafts", "draft-a"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        status: "draft",
      })
      await setDoc(doc(db, "knowledge_sources", "ks-a"), {
        firmId: "firm-a",
        classification: "internal",
        scope: "firm",
        matterId: null,
        kind: "paste",
        status: "ready",
      })
      await setDoc(doc(db, "firm_style_profiles", "firm-a_firm"), {
        firmId: "firm-a",
        scope: "firm",
        classification: "internal",
        status: "draft",
        partnerUserId: null,
      })
      await setDoc(doc(db, "p4_notifications", "n-a"), {
        firmId: "firm-a",
        userId: "assoc",
        classification: "confidential",
        matterId: "matter-1",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("denies unconstrained list of court_appearances and allows get of a readable row", async () => {
    const assoc = env.authenticatedContext("assoc", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDocs(collection(assoc, "court_appearances")))
    await assertSucceeds(getDoc(doc(assoc, "court_appearances", "app-a")))
  })

  it("denies a knowledge_sources list that does not constrain kind, and returns only permitted rows when constrained", async () => {
    const assoc = env.authenticatedContext("assoc", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDocs(query(collection(assoc, "knowledge_sources"), where("firmId", "==", "firm-a"))))
    const allowed = await assertSucceeds(
      getDocs(
        query(
          collection(assoc, "knowledge_sources"),
          where("firmId", "==", "firm-a"),
          where("kind", "in", ["paste", "docx"]),
          where("scope", "==", "firm"),
          where("matterId", "==", null),
          where("classification", "==", "internal")
        )
      )
    )
    expect(allowed.docs.map((d) => d.id)).toEqual(["ks-a"])
  })

  it("denies cross-firm get on court_appearances, follow_ups, drafts and knowledge_sources", async () => {
    const outsider = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(outsider, "court_appearances", "app-a")))
    await assertFails(getDoc(doc(outsider, "follow_ups", "fu-a")))
    await assertFails(getDoc(doc(outsider, "drafts", "draft-a")))
    await assertFails(getDoc(doc(outsider, "knowledge_sources", "ks-a")))
    await assertFails(getDoc(doc(outsider, "firm_style_profiles", "firm-a_firm")))
    await assertFails(getDoc(doc(outsider, "p4_notifications", "n-a")))
  })

  it("denies client get and list on dashboard source collections", async () => {
    const client = env.authenticatedContext("client", claims("firm-a", "client", "confidential")).firestore()
    await assertFails(getDoc(doc(client, "court_appearances", "app-a")))
    await assertFails(getDocs(query(collection(client, "court_appearances"), where("firmId", "==", "firm-a"))))
    await assertFails(getDoc(doc(client, "knowledge_sources", "ks-a")))
    await assertFails(getDoc(doc(client, "p4_notifications", "n-a")))
  })

  it("denies client writes to source collections", async () => {
    const assoc = env.authenticatedContext("assoc", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(setDoc(doc(assoc, "court_appearances", "hack"), { firmId: "firm-a" }))
    await assertFails(setDoc(doc(assoc, "p4_notifications", "hack"), { firmId: "firm-a", userId: "assoc" }))
  })
})
