/**
 * L2.2 associate roster marks and changes: tenant isolation, live matter label, enum allowlists.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

function claims(firmId: string, role: string, clearanceLevel: string) {
  return { firmId, role, clearanceLevel }
}

describe("associate roster rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-l22-roster",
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
      await setDoc(doc(db, "users", "peer"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "inactive"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "loose"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matters", "matter-up"), { firmId: "firm-a", classification: "privileged", title: "Up" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "matter_members", "matter-1_inactive"), { firmId: "firm-a", matterId: "matter-1", userId: "inactive", active: false })
      await setDoc(doc(db, "matter_members", "matter-1_loose"), { firmId: "firm-a", matterId: "matter-1", userId: "loose", active: "yes" })
      await setDoc(doc(db, "matter_members", "matter-up_associate"), { firmId: "firm-a", matterId: "matter-up", userId: "associate" })
      await setDoc(doc(db, "matter_members", "matter-up_partner"), { firmId: "firm-a", matterId: "matter-up", userId: "partner" })
      const mark = (id: string, extra: Record<string, unknown>) =>
        setDoc(doc(db, "associate_roster_marks", id), {
          firmId: "firm-a",
          matterId: "matter-1",
          advocateId: "associate",
          initials: "SS",
          role: "lead",
          status: "active",
          classification: "confidential",
          ...extra,
        })
      await mark("mark-ok", {})
      await mark("mark-priv", { classification: "privileged" })
      await mark("mark-bad-role", { role: "boss" })
      await mark("mark-bad-status", { status: "draft" })
      await mark("mark-unlabelled", { classification: "secret" })
      await mark("mark-up", { matterId: "matter-up", classification: "confidential" })
      await setDoc(doc(db, "associate_roster_changes", "chg-ok"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "mark",
        status: "recorded",
        role: "lead",
        classification: "confidential",
        advocateId: "associate",
      })
      await setDoc(doc(db, "associate_roster_changes", "chg-bad-kind"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "note",
        status: "recorded",
        role: "lead",
        classification: "confidential",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("lets a cleared member get an active mark and denies unknown enums, missing labels, and inactive membership", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertSucceeds(getDoc(doc(associate, "associate_roster_marks", "mark-ok")))
    await assertFails(getDoc(doc(associate, "associate_roster_marks", "mark-priv")))
    await assertFails(getDoc(doc(associate, "associate_roster_marks", "mark-bad-role")))
    await assertFails(getDoc(doc(associate, "associate_roster_marks", "mark-bad-status")))
    await assertFails(getDoc(doc(associate, "associate_roster_marks", "mark-unlabelled")))
    await assertFails(getDoc(doc(associate, "associate_roster_marks", "mark-up")))
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "associate_roster_marks", "mark-up")))
    const peer = env.authenticatedContext("peer", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(peer, "associate_roster_marks", "mark-ok")))
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(other, "associate_roster_marks", "mark-ok")))
    const inactive = env.authenticatedContext("inactive", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(inactive, "associate_roster_marks", "mark-ok")))
    const loose = env.authenticatedContext("loose", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(loose, "associate_roster_marks", "mark-ok")))
    await assertSucceeds(getDoc(doc(associate, "associate_roster_changes", "chg-ok")))
    await assertFails(getDoc(doc(associate, "associate_roster_changes", "chg-bad-kind")))
  })

  it("denies a broad list and returns only permitted rows for a constrained list", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDocs(query(collection(db, "associate_roster_marks"), where("firmId", "==", "firm-a"))))
    const allowed = await assertSucceeds(
      getDocs(
        query(
          collection(db, "associate_roster_marks"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("status", "==", "active"),
          where("role", "==", "lead"),
          where("classification", "==", "confidential")
        )
      )
    )
    const ids = allowed.docs.map((row) => row.id)
    expect(ids).toContain("mark-ok")
    expect(ids).not.toContain("mark-priv")
    expect(ids).not.toContain("mark-bad-role")
    await assertFails(getDocs(query(collection(db, "associate_roster_changes"), where("firmId", "==", "firm-a"))))
    const changes = await assertSucceeds(
      getDocs(
        query(
          collection(db, "associate_roster_changes"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("status", "==", "recorded"),
          where("kind", "==", "mark"),
          where("role", "==", "lead"),
          where("classification", "==", "confidential")
        )
      )
    )
    expect(changes.docs.map((row) => row.id)).toEqual(["chg-ok"])
  })

  it("denies client writes", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(
      setDoc(doc(db, "associate_roster_marks", "forged"), {
        firmId: "firm-a",
        matterId: "matter-1",
        role: "lead",
        status: "active",
        classification: "confidential",
      })
    )
  })

  it("denies update and delete on associate_roster_changes", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(updateDoc(doc(db, "associate_roster_changes", "chg-ok"), { initials: "ZZ" }))
    await assertFails(deleteDoc(doc(db, "associate_roster_changes", "chg-ok")))
  })
})
