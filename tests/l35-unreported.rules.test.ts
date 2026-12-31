/**
 * L3.5 unreported_judgments rules: tenant isolation, clearance, membership, kind/source allowlists.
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

const row = (over: Record<string, unknown> = {}) => ({
  firmId: "firm-a",
  source: "unreported",
  kind: "paste",
  scope: "firm",
  matterId: null,
  classification: "internal",
  title: "Synthetic unreported",
  parties: ["Ali", "State"],
  ...over,
})

describe("L3.5 unreported_judgments rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-l35-unreported",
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
      await setDoc(doc(db, "users", "clerk"), { firmId: "firm-a", role: "clerk", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), {
        firmId: "firm-b",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "peer"), {
        firmId: "firm-a",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "inactive"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matters", "matter-priv"), { firmId: "firm-a", classification: "privileged", title: "M2" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "associate",
      })
      await setDoc(doc(db, "users", "yesactive"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "nullactive"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "matter_members", "matter-1_inactive"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "inactive",
        active: false,
      })
      await setDoc(doc(db, "matter_members", "matter-1_yesactive"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "yesactive",
        active: "yes",
      })
      await setDoc(doc(db, "matter_members", "matter-1_nullactive"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "nullactive",
        active: null,
      })
      await setDoc(doc(db, "unreported_judgments", "ur-firm"), row())
      await setDoc(doc(db, "unreported_judgments", "ur-priv"), row({ classification: "privileged" }))
      await setDoc(
        doc(db, "unreported_judgments", "ur-matter"),
        row({ scope: "matter", matterId: "matter-1", classification: "confidential" })
      )
      await setDoc(doc(db, "unreported_judgments", "ur-unlabelled"), row({ classification: "" }))
      await setDoc(doc(db, "unreported_judgments", "ur-noscope"), row({ scope: "unknown" }))
      await setDoc(doc(db, "unreported_judgments", "ur-nokind"), row({ kind: "" }))
      await setDoc(doc(db, "unreported_judgments", "ur-badkind"), row({ kind: "draft" }))
      await setDoc(doc(db, "unreported_judgments", "ur-nosource"), row({ source: "reported" }))
      await setDoc(doc(db, "unreported_judgments", "ur-docx"), row({ kind: "docx" }))
      await setDoc(
        doc(db, "unreported_judgments", "ur-matter-upgraded"),
        row({ scope: "matter", matterId: "matter-priv", classification: "internal" })
      )
      await setDoc(
        doc(db, "unreported_judgments", "ur-stored-priv"),
        row({ scope: "matter", matterId: "matter-1", classification: "privileged" })
      )
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("partner gets a firm-wide internal row and is denied unlabelled, unknown scope, missing kind, reported source", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(db, "unreported_judgments", "ur-firm")))
    await assertFails(getDoc(doc(db, "unreported_judgments", "ur-unlabelled")))
    await assertFails(getDoc(doc(db, "unreported_judgments", "ur-noscope")))
    await expect(getDoc(doc(db, "unreported_judgments", "ur-nokind"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    await expect(getDoc(doc(db, "unreported_judgments", "ur-badkind"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    await expect(getDoc(doc(db, "unreported_judgments", "ur-nosource"))).rejects.toMatchObject({
      code: "permission-denied",
    })
  })

  it("associate cannot get a privileged firm-wide row", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(db, "unreported_judgments", "ur-priv"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    await assertSucceeds(getDoc(doc(db, "unreported_judgments", "ur-firm")))
    await assertSucceeds(getDoc(doc(db, "unreported_judgments", "ur-matter")))
  })

  it("non-member, intern, clerk and cross-firm are denied matter-bound and firm-wide gets", async () => {
    const peer = env.authenticatedContext("peer", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await expect(getDoc(doc(peer, "unreported_judgments", "ur-matter"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    await assertSucceeds(getDoc(doc(peer, "unreported_judgments", "ur-firm")))
    const intern = env.authenticatedContext("intern", claims("firm-a", "intern", "internal")).firestore()
    await expect(getDoc(doc(intern, "unreported_judgments", "ur-firm"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    const clerk = env.authenticatedContext("clerk", claims("firm-a", "clerk", "internal")).firestore()
    await expect(getDoc(doc(clerk, "unreported_judgments", "ur-firm"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await expect(getDoc(doc(other, "unreported_judgments", "ur-firm"))).rejects.toMatchObject({
      code: "permission-denied",
    })
  })

  it("treats active:false membership as non-member", async () => {
    const db = env.authenticatedContext("inactive", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(db, "unreported_judgments", "ur-matter"))).rejects.toMatchObject({
      code: "permission-denied",
    })
  })

  it("treats membership active 'yes' or null as not active", async () => {
    const yes = env.authenticatedContext("yesactive", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(yes, "unreported_judgments", "ur-matter"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    const nulled = env.authenticatedContext("nullactive", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(nulled, "unreported_judgments", "ur-matter"))).rejects.toMatchObject({
      code: "permission-denied",
    })
  })

  it("folds the live matter label: associate is denied after the matter is privileged", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(db, "unreported_judgments", "ur-matter-upgraded"))).rejects.toMatchObject({
      code: "permission-denied",
    })
  })

  it("denies a stored privileged label on a confidential matter", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await expect(getDoc(doc(db, "unreported_judgments", "ur-stored-priv"))).rejects.toMatchObject({
      code: "permission-denied",
    })
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "unreported_judgments", "ur-stored-priv")))
  })

  it("denies a broad unconstrained list", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDocs(query(collection(db, "unreported_judgments"), where("firmId", "==", "firm-a"))))
  })

  it("a kind+source constrained list returns only permitted documents", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    const allowed = await assertSucceeds(
      getDocs(
        query(
          collection(db, "unreported_judgments"),
          where("firmId", "==", "firm-a"),
          where("kind", "in", ["paste", "docx"]),
          where("source", "==", "unreported"),
          where("scope", "==", "firm"),
          where("matterId", "==", null),
          where("classification", "==", "internal")
        )
      )
    )
    const ids = allowed.docs.map((d) => d.id)
    expect(ids).toContain("ur-firm")
    expect(ids).toContain("ur-docx")
    expect(ids).not.toContain("ur-priv")
    expect(ids).not.toContain("ur-matter")
    expect(ids).not.toContain("ur-badkind")
    expect(ids).not.toContain("ur-nosource")
  })

  it("client writes are denied", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(setDoc(doc(db, "unreported_judgments", "ur-new"), row({ title: "forged" })))
  })
})
