/**
 * D7 Trial Case Analyzer: tenant isolation, clearance, active membership, status allowlist.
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

describe("d7 trial brief rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-d7-trial",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "limited"), { firmId: "firm-a", role: "associate", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "inactive"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_limited"), { firmId: "firm-a", matterId: "matter-1", userId: "limited", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_inactive"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "inactive",
        active: false,
      })
      await setDoc(doc(db, "trial_briefs", "matter-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        status: "fresh",
        groundedOnly: true,
      })
      await setDoc(doc(db, "trial_briefs", "matter-unknown"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        status: "mystery",
        groundedOnly: true,
      })
      await setDoc(doc(db, "trial_briefs", "matter-unlabelled"), {
        firmId: "firm-a",
        matterId: "matter-1",
        status: "fresh",
        groundedOnly: true,
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("lets a cleared active member get the brief and denies client writes", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "trial_briefs", "matter-1")))
    await assertFails(setDoc(doc(partner, "trial_briefs", "matter-1"), { firmId: "firm-a", matterId: "matter-1", classification: "internal", status: "fresh" }))
  })

  it("denies a broad unconstrained list and allows a status-constrained list of permitted rows", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDocs(collection(partner, "trial_briefs")))
    await assertFails(getDocs(query(collection(partner, "trial_briefs"), where("firmId", "==", "firm-a"))))
    const listed = await assertSucceeds(
      getDocs(
        query(
          collection(partner, "trial_briefs"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("status", "in", ["fresh", "stale"]),
          where("classification", "==", "confidential")
        )
      )
    )
    expect(listed.docs.map((row) => row.id)).toEqual(["matter-1"])
  })

  it("denies unknown status, missing label, low clearance, inactive membership, intern, and cross-firm get", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(partner, "trial_briefs", "matter-unknown")))
    await assertFails(getDoc(doc(partner, "trial_briefs", "matter-unlabelled")))
    const limited = env.authenticatedContext("limited", claims("firm-a", "associate", "internal")).firestore()
    await assertFails(getDoc(doc(limited, "trial_briefs", "matter-1")))
    const inactive = env.authenticatedContext("inactive", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(inactive, "trial_briefs", "matter-1")))
    const intern = env.authenticatedContext("intern", claims("firm-a", "intern", "internal")).firestore()
    await assertFails(getDoc(doc(intern, "trial_briefs", "matter-1")))
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(other, "trial_briefs", "matter-1")))
  })
})
