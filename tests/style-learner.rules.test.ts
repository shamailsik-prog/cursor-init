/**
 * Module 15: tenant isolation, clearance, matter membership on feedback, server-only writes.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("style learner rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-style-learner",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "firm_style_profiles", "firm-a_firm"), {
        firmId: "firm-a",
        scope: "firm",
        classification: "confidential",
        status: "draft",
      })
      await setDoc(doc(db, "firm_style_profiles", "firm-a_priv"), {
        firmId: "firm-a",
        scope: "firm",
        classification: "privileged",
        status: "draft",
      })
      await setDoc(doc(db, "firm_style_profiles", "firm-a_partner_partner"), {
        firmId: "firm-a",
        scope: "partner",
        partnerUserId: "partner",
        classification: "confidential",
        status: "draft",
      })
      await setDoc(doc(db, "matters", "matter-2"), { firmId: "firm-a", classification: "confidential", title: "M2" })
      await setDoc(doc(db, "firm_style_feedback", "fb-nonmember"), {
        firmId: "firm-a",
        matterId: "matter-2",
        draftId: "draft-2",
        profileId: "firm-a_firm",
        classification: "confidential",
      })
      await setDoc(doc(db, "firm_style_feedback", "fb-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        draftId: "draft-1",
        profileId: "firm-a_firm",
        classification: "confidential",
      })
      await setDoc(doc(db, "firm_style_feedback", "fb-intern"), {
        firmId: "firm-a",
        matterId: "matter-1",
        draftId: "draft-3",
        profileId: "firm-a_firm",
        classification: "internal",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("allows cleared staff to read a firm profile at or below clearance", async () => {
    const db = env.authenticatedContext("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertSucceeds(getDoc(doc(db, "firm_style_profiles", "firm-a_firm")))
  })

  it("denies a profile above caller clearance", async () => {
    const db = env.authenticatedContext("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(db, "firm_style_profiles", "firm-a_priv")))
  })

  it("denies client writes to profiles and feedback", async () => {
    const db = env.authenticatedContext("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertFails(setDoc(doc(db, "firm_style_profiles", "hack"), { firmId: "firm-a", classification: "public" }))
    await assertFails(setDoc(doc(db, "firm_style_feedback", "hack"), { firmId: "firm-a", matterId: "matter-1", classification: "public" }))
  })

  it("feedback read requires matter membership", async () => {
    const db = env.authenticatedContext("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertSucceeds(getDoc(doc(db, "firm_style_feedback", "fb-1")))
  })

  it("mutant M14 guard: feedback read denies non-members", async () => {
    const db = env.authenticatedContext("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(db, "firm_style_feedback", "fb-nonmember")))
  })

  it("denies interns from reading style profiles", async () => {
    const db = env.authenticatedContext("intern", { firmId: "firm-a", role: "intern", clearanceLevel: "internal" }).firestore()
    await assertFails(getDoc(doc(db, "firm_style_profiles", "firm-a_firm")))
  })

  it("mutant M18 guard: interns cannot read firm_style_feedback", async () => {
    const db = env.authenticatedContext("intern", { firmId: "firm-a", role: "intern", clearanceLevel: "internal" }).firestore()
    await assertFails(getDoc(doc(db, "firm_style_feedback", "fb-intern")))
  })

  it("partner-scope profile read is limited to the owner", async () => {
    const db = env.authenticatedContext("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(db, "firm_style_profiles", "firm-a_partner_partner")))
  })
})