/**
 * Module 21 citation pins. Privileged rows are visible only to a cleared reader
 * in the same firm. Clients cannot write. Cross-firm reads fail.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("citation pin rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-citation-pins",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), {
        firmId: "firm-a",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "associate"), {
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
      await setDoc(doc(db, "matters", "matter-a"), { firmId: "firm-a", classification: "privileged" })
      await setDoc(doc(db, "matter_members", "matter-a_partner"), { firmId: "firm-a", matterId: "matter-a", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-a_associate"), { firmId: "firm-a", matterId: "matter-a", userId: "associate" })
      await setDoc(doc(db, "citation_pins", "secret"), {
        firmId: "firm-a",
        matterId: "matter-a",
        classification: "privileged",
        citation: "2099 SCMR 1002",
        judgmentId: "11111111-1111-4111-8111-111111111112",
        caseTitle: "Synthetic privileged",
        createdBy: "partner",
      })
      await setDoc(doc(db, "citation_pins", "open"), {
        firmId: "firm-a",
        matterId: null,
        classification: "public",
        citation: "2099 SCMR 1001",
        judgmentId: "11111111-1111-4111-8111-111111111111",
        caseTitle: "Synthetic public",
        createdBy: "partner",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  function db(uid: string, claims: Record<string, unknown>) {
    return env.authenticatedContext(uid, claims).firestore()
  }

  it("shows a privileged pin to a cleared partner and hides it from a confidential associate", async () => {
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await assertSucceeds(getDoc(doc(partner, "citation_pins", "secret")))
    await assertFails(getDoc(doc(associate, "citation_pins", "secret")))
    await assertSucceeds(getDoc(doc(associate, "citation_pins", "open")))
  })

  it("refuses another firm and a client write", async () => {
    const other = db("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted" })
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    await assertFails(getDoc(doc(other, "citation_pins", "open")))
    await assertFails(
      setDoc(doc(partner, "citation_pins", "forged"), {
        firmId: "firm-a",
        matterId: null,
        classification: "public",
        citation: "2099 SCMR 1009",
      })
    )
  })
})
