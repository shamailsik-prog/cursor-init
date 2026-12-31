/**
 * L11.2 stores nothing. Existing argument_sets and argument_set_versions stay
 * tenant-isolated. Client writes remain denied. Broad lists stay firm-scoped.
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

describe("l112 argument strategy source rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-l112-strategy",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "argument_sets", "set-ok"), {
        firmId: "firm-a",
        matterIds: ["matter-1"],
        classification: "confidential",
        maxCitationClassification: "confidential",
        createdBy: "partner",
        proposition: "Synthetic proposition",
      })
      await setDoc(doc(db, "argument_sets", "set-high"), {
        firmId: "firm-a",
        matterIds: ["matter-1"],
        classification: "privileged",
        maxCitationClassification: "privileged",
        createdBy: "partner",
        proposition: "High label",
      })
      await setDoc(doc(db, "argument_sets", "set-b"), {
        firmId: "firm-b",
        matterIds: ["matter-b"],
        classification: "confidential",
        maxCitationClassification: "confidential",
        createdBy: "other",
        proposition: "Other firm",
      })
      await setDoc(doc(db, "argument_set_versions", "set-ok_1"), {
        firmId: "firm-a",
        setId: "set-ok",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("lets a cleared partner get a labelled same-firm set and denies client writes", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "argument_sets", "set-ok")))
    await assertFails(setDoc(doc(partner, "argument_sets", "set-ok"), { firmId: "firm-a" }))
    await assertFails(setDoc(doc(partner, "argument_strategy", "plan-1"), { firmId: "firm-a", matterId: "matter-1" }))
  })

  it("denies get of an unlabelled set, an above-clearance set, and a cross-firm set", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(associate, "argument_sets", "set-high")))
    await assertFails(getDoc(doc(other, "argument_sets", "set-ok")))
  })

  it("denies a broad unconstrained list and allows a firm-constrained list of permitted sets only", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDocs(collection(partner, "argument_sets")))
    await assertFails(getDocs(query(collection(partner, "argument_sets"), where("firmId", "==", "firm-a"))))
    const listed = await assertSucceeds(
      getDocs(
        query(
          collection(partner, "argument_sets"),
          where("firmId", "==", "firm-a"),
          where("classification", "==", "confidential"),
          where("maxCitationClassification", "==", "confidential")
        )
      )
    )
    const ids = listed.docs.map((row) => row.id).sort()
    expect(ids).toEqual(["set-ok"])
    expect(ids).not.toContain("set-b")
    expect(ids).not.toContain("set-high")
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(
      getDocs(
        query(
          collection(associate, "argument_sets"),
          where("firmId", "==", "firm-a"),
          where("classification", "==", "privileged"),
          where("maxCitationClassification", "==", "privileged")
        )
      )
    )
  })

  it("denies get of an unlabelled argument set", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "argument_sets", "set-unlabelled"), {
        firmId: "firm-a",
        matterIds: ["matter-1"],
        createdBy: "partner",
        proposition: "No label",
      })
    })
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(associate, "argument_sets", "set-unlabelled")))
  })

  it("denies get and list of argument_set_versions across firms", async () => {
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(other, "argument_set_versions", "set-ok_1")))
    await assertFails(getDocs(collection(other, "argument_set_versions")))
  })
})
