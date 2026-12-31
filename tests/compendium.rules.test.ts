/**
 * Module 20: tenant isolation, clearance, matter membership, server-only writes.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("compendium rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-compendium",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "peer"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "compendiums", "cmp-internal"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-1",
        classification: "confidential",
      })
      await setDoc(doc(db, "compendiums", "cmp-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-2",
        classification: "privileged",
      })
      await setDoc(doc(db, "compendium_versions", "cmp-internal_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-internal",
        classification: "confidential",
      })
    })
  })

  afterAll(async () => {
    await env?.cleanup()
  })

  function db(uid: string, claims: Record<string, string>) {
    return env.authenticatedContext(uid, claims).firestore()
  }

  it("partner member reads a cleared row; outsider, other firm, and under-clearance fail", async () => {
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    const other = db("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted" })
    const intern = db("intern", { firmId: "firm-a", role: "intern", clearanceLevel: "internal" })
    const peer = db("peer", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    await assertSucceeds(getDoc(doc(partner, "compendiums", "cmp-internal")))
    await assertSucceeds(getDoc(doc(associate, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(associate, "compendiums", "cmp-priv")))
    await assertFails(getDoc(doc(other, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(intern, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(peer, "compendiums", "cmp-internal")))
    await assertSucceeds(getDoc(doc(partner, "compendium_versions", "cmp-internal_1")))
    await assertFails(
      setDoc(doc(partner, "compendiums", "cmp-new"), { firmId: "firm-a", matterId: "matter-1", classification: "confidential" })
    )
  })
})
