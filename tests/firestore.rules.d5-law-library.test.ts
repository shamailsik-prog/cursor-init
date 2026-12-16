import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it, vi } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { collection, doc, getDoc, getDocs, query, setDoc, setLogLevel, where } from "firebase/firestore"

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "lib-firm"
const OTHER = "lib-firm-b"

async function authed(uid: string, claims: Record<string, string>) {
  const record: Record<string, unknown> = { active: true }
  for (const key of ["firmId", "role", "clearanceLevel"] as const) {
    if (claims[key] !== undefined) record[key] = claims[key]
  }
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", uid), record, { merge: true })
    await setDoc(doc(ctx.firestore(), "firms", claims.firmId ?? FIRM), { name: "Law library rules firm" }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(uid, { ...claims, firebase })
}

describe("library_bookmarks rules (Module 34)", () => {
  beforeAll(async () => {
    setLogLevel("error")
    testEnv = await initializeTestEnvironment({ projectId: "law-library-rules", firestore: { rules: RULES } })
  })
  afterAll(async () => {
    await testEnv.cleanup()
  })

  it("public-clearance owner can read their own internal-classified bookmark (MED-R3-1)", async () => {
    const id = "mark-public-owner"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "owner-public",
        authorityKind: "statute_section",
        authorityId: "s-pub",
        classification: "internal",
      })
    })
    const owner = await authed("owner-public", { firmId: FIRM, role: "associate", clearanceLevel: "public" })
    await assertSucceeds(getDoc(doc(owner.firestore(), "library_bookmarks", id)))
  })

  it("staff can read their own bookmark; clients cannot", async () => {
    const id = "mark-1"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "p1",
        authorityKind: "statute_section",
        authorityId: "s1",
        classification: "internal",
      })
    })
    const partner = await authed("p1", { firmId: FIRM, role: "partner", clearanceLevel: "privileged" })
    await assertSucceeds(getDoc(doc(partner.firestore(), "library_bookmarks", id)))
    const client = await authed("c1", { firmId: FIRM, role: "client", clearanceLevel: "public" })
    await assertFails(getDoc(doc(client.firestore(), "library_bookmarks", id)))
  })

  it("same-firm clerk cannot read another user's bookmark", async () => {
    const id = "mark-owner"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "owner-uid",
        authorityKind: "statute_section",
        authorityId: "s-owner",
        classification: "internal",
        note: "private note",
      })
    })
    const clerk = await authed("clerk-uid", { firmId: FIRM, role: "clerk", clearanceLevel: "privileged" })
    await assertFails(getDoc(doc(clerk.firestore(), "library_bookmarks", id)))
  })

  it("list returns only the owner's bookmarks (M13)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", "mine"), {
        firmId: FIRM,
        userId: "lister",
        authorityKind: "statute_section",
        authorityId: "s-mine",
        classification: "public",
      })
      await setDoc(doc(ctx.firestore(), "library_bookmarks", "theirs"), {
        firmId: FIRM,
        userId: "other",
        authorityKind: "statute_section",
        authorityId: "s-other",
        classification: "public",
      })
    })
    const lister = await authed("lister", { firmId: FIRM, role: "clerk", clearanceLevel: "internal" })
    const snap = await assertSucceeds(getDocs(query(collection(lister.firestore(), "library_bookmarks"), where("userId", "==", "lister"))))
    expect(snap.docs.map((d) => d.id).sort()).toEqual(["mine"])
  })

  it("list denies when the bookmark belongs to another user", async () => {
    const id = "mark-list"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "owner-uid",
        authorityKind: "citation",
        authorityId: "j1",
        classification: "public",
      })
    })
    const partner = await authed("partner-uid", { firmId: FIRM, role: "partner", clearanceLevel: "privileged" })
    await assertFails(getDoc(doc(partner.firestore(), "library_bookmarks", id)))
  })

  it("same-firm staff cannot read another firm's bookmark", async () => {
    const id = "mark-xfirm"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: OTHER,
        userId: "u2",
        authorityKind: "statute_section",
        authorityId: "s2",
        classification: "internal",
      })
    })
    const partner = await authed("p2", { firmId: FIRM, role: "partner", clearanceLevel: "privileged" })
    await assertFails(getDoc(doc(partner.firestore(), "library_bookmarks", id)))
  })

  it("low-clearance staff cannot read a privileged-restricted bookmark they own", async () => {
    const id = "mark-restricted"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "cl1",
        authorityKind: "citation",
        authorityId: "judgment-2099",
        classification: "privileged-restricted",
      })
    })
    const clerk = await authed("cl1", { firmId: FIRM, role: "clerk", clearanceLevel: "public" })
    await assertFails(getDoc(doc(clerk.firestore(), "library_bookmarks", id)))
    const partner = await authed("p3", { firmId: FIRM, role: "partner", clearanceLevel: "privileged-restricted" })
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", "mark-pr"), {
        firmId: FIRM,
        userId: "p3",
        authorityKind: "citation",
        authorityId: "j-pr",
        classification: "privileged-restricted",
      })
    })
    await assertSucceeds(getDoc(doc(partner.firestore(), "library_bookmarks", "mark-pr")))
  })
})