/**
 * A client cannot set or change matter_members.role, and cannot delete a membership row.
 * A note update that does not touch role still succeeds. The membership API (Admin SDK) is
 * the only path that sets the role or removes a row.
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, setLogLevel, Timestamp, updateDoc } from "firebase/firestore"

const EMU = Boolean(process.env.FIRESTORE_EMULATOR_HOST)
const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "role-firm"
const MATTER = "roleMatter"

const PARTNER = { uid: "role-partner", claims: { firmId: FIRM, role: "partner", clearanceLevel: "privileged-restricted" } }
const CLERK = { uid: "role-clerk", claims: { firmId: FIRM, role: "clerk", clearanceLevel: "internal" } }
const OTHER = { uid: "role-other", claims: { firmId: FIRM, role: "associate", clearanceLevel: "internal" } }
const INTERN = { uid: "role-intern", claims: { firmId: FIRM, role: "intern", clearanceLevel: "internal" } }

type Caller = { uid: string; claims: Record<string, string> }

describe.skipIf(!EMU)("matter_members role and delete are server-only", () => {
  let testEnv: RulesTestEnvironment

  beforeAll(async () => {
    setLogLevel("silent")
    testEnv = await initializeTestEnvironment({
      projectId: "sikander-matter-member-role",
      firestore: { rules: RULES },
    })
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "matters", MATTER), { firmId: FIRM, title: "Role lock", classification: "internal" })
      for (const caller of [PARTNER, CLERK, OTHER, INTERN]) {
        await setDoc(doc(db, "users", caller.uid), { ...caller.claims, active: true })
      }
      await setDoc(doc(db, "matter_members", `${MATTER}_${PARTNER.uid}`), {
        firmId: FIRM,
        matterId: MATTER,
        userId: PARTNER.uid,
        addedBy: PARTNER.uid,
        classification: "internal",
        role: "partner",
        createdAt: Timestamp.now(),
      })
      await setDoc(doc(db, "matter_members", `${MATTER}_${CLERK.uid}`), {
        firmId: FIRM,
        matterId: MATTER,
        userId: CLERK.uid,
        addedBy: PARTNER.uid,
        classification: "internal",
        role: "clerk",
        createdAt: Timestamp.now(),
      })
    })
  }, 120_000)

  afterAll(async () => {
    await testEnv?.cleanup()
  })

  async function readMember(id: string) {
    let snap: Awaited<ReturnType<typeof getDoc>> | undefined
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      snap = await getDoc(doc(ctx.firestore(), "matter_members", id))
    })
    if (!snap) throw new Error(`matter_members/${id} was not read`)
    return snap
  }

  async function as(caller: Caller) {
    const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
    return testEnv.authenticatedContext(caller.uid, { ...caller.claims, firebase }).firestore()
  }

  it("lets a member partner update a note and refuses a role change", async () => {
    const db = await as(PARTNER)
    const ref = doc(db, "matter_members", `${MATTER}_${CLERK.uid}`)
    await assertSucceeds(updateDoc(ref, { note: "lead" }))
    await assertFails(updateDoc(ref, { role: "intern" }))
    const stored = await readMember(`${MATTER}_${CLERK.uid}`)
    expect(stored.get("role")).toBe("clerk")
    expect(stored.get("note")).toBe("lead")
  })

  it("refuses a client delete of a membership row", async () => {
    const db = await as(PARTNER)
    await assertFails(deleteDoc(doc(db, "matter_members", `${MATTER}_${CLERK.uid}`)))
    const stored = await readMember(`${MATTER}_${CLERK.uid}`)
    expect(stored.exists()).toBe(true)
  })

  it("refuses a client create that sets role, and allows one that does not", async () => {
    const db = await as(PARTNER)
    const row = {
      firmId: FIRM,
      matterId: MATTER,
      userId: OTHER.uid,
      addedBy: PARTNER.uid,
      classification: "internal",
    }
    await assertFails(setDoc(doc(db, "matter_members", `${MATTER}_${OTHER.uid}`), { ...row, role: "associate", createdAt: serverTimestamp() }))
    await assertSucceeds(setDoc(doc(db, "matter_members", `${MATTER}_${OTHER.uid}`), { ...row, createdAt: serverTimestamp() }))
    const stored = await readMember(`${MATTER}_${OTHER.uid}`)
    expect(stored.exists()).toBe(true)
    expect(stored.get("role")).toBeUndefined()
  })

  it("refuses an arbitrary role, deletion of the last partner row, and seating an intern as partner", async () => {
    const db = await as(PARTNER)
    const clerkRef = doc(db, "matter_members", `${MATTER}_${CLERK.uid}`)
    await assertFails(updateDoc(clerkRef, { role: "god" }))
    const clerk = await readMember(`${MATTER}_${CLERK.uid}`)
    expect(clerk.get("role")).toBe("clerk")

    const partnerRef = doc(db, "matter_members", `${MATTER}_${PARTNER.uid}`)
    await assertFails(deleteDoc(partnerRef))
    const partner = await readMember(`${MATTER}_${PARTNER.uid}`)
    expect(partner.exists()).toBe(true)
    expect(partner.get("role")).toBe("partner")

    const internId = `${MATTER}_${INTERN.uid}`
    const base = {
      firmId: FIRM,
      matterId: MATTER,
      userId: INTERN.uid,
      addedBy: PARTNER.uid,
      classification: "internal",
    }
    await assertFails(setDoc(doc(db, "matter_members", internId), { ...base, role: "partner", createdAt: serverTimestamp() }))
    await assertSucceeds(setDoc(doc(db, "matter_members", internId), { ...base, createdAt: serverTimestamp() }))
    await assertFails(updateDoc(doc(db, "matter_members", internId), { role: "partner" }))
    const intern = await readMember(internId)
    expect(intern.exists()).toBe(true)
    expect(intern.get("role")).toBeUndefined()
  })
})
