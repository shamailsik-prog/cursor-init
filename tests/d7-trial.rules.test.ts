/**
 * D7 Trial Case Analyzer: trial_briefs is server-only. Client get and list are denied
 * so a later source-label upgrade cannot be bypassed through Firestore.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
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
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate", active: true })
      await setDoc(doc(db, "trial_briefs", "matter-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        status: "fresh",
        groundedOnly: true,
      })
      // Distinct ids so an unknown status or a missing label is not the matter-1 row.
      await setDoc(doc(db, "matters", "matter-unknown-status"), { firmId: "firm-a", classification: "confidential", title: "Unknown status" })
      await setDoc(doc(db, "matter_members", "matter-unknown-status_partner"), {
        firmId: "firm-a",
        matterId: "matter-unknown-status",
        userId: "partner",
        active: true,
      })
      await setDoc(doc(db, "trial_briefs", "matter-unknown-status"), {
        firmId: "firm-a",
        matterId: "matter-unknown-status",
        classification: "confidential",
        status: "archived",
        groundedOnly: true,
      })
      await setDoc(doc(db, "matters", "matter-missing-label"), { firmId: "firm-a", classification: "confidential", title: "Missing label" })
      await setDoc(doc(db, "matter_members", "matter-missing-label_partner"), {
        firmId: "firm-a",
        matterId: "matter-missing-label",
        userId: "partner",
        active: true,
      })
      await setDoc(doc(db, "trial_briefs", "matter-missing-label"), {
        firmId: "firm-a",
        matterId: "matter-missing-label",
        status: "fresh",
        groundedOnly: true,
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("denies client get, list, and writes even for a cleared active partner", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(partner, "trial_briefs", "matter-1")))
    await assertFails(getDocs(collection(partner, "trial_briefs")))
    await assertFails(getDocs(query(collection(partner, "trial_briefs"), where("firmId", "==", "firm-a"))))
    await assertFails(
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
    await assertFails(setDoc(doc(partner, "trial_briefs", "matter-1"), { firmId: "firm-a", matterId: "matter-1", classification: "internal", status: "fresh" }))
  })

  it("denies a confidential member and a cross-firm partner", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(associate, "trial_briefs", "matter-1")))
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(other, "trial_briefs", "matter-1")))
    await assertFails(getDocs(query(collection(other, "trial_briefs"), where("firmId", "==", "firm-a"))))
  })

  it("denies the unknown-status brief and the missing-label brief on their own ids", async () => {
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(partner, "trial_briefs", "matter-unknown-status")))
    await assertFails(getDoc(doc(partner, "trial_briefs", "matter-missing-label")))
    await assertFails(
      getDocs(
        query(
          collection(partner, "trial_briefs"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-unknown-status"),
          where("status", "==", "archived")
        )
      )
    )
  })
})
