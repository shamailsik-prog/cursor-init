import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore"

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")

const FIRM = "d5-statutes-firm"
const OTHER = "d5-statutes-firm-b"
const MATTER = "d5-statutes-matter"
const PIN = "d5-statutes-pin"

type Caller = { uid: string; claims: Record<string, unknown> }
const caller = (uid: string, firmId: string, role: string, clearanceLevel = "privileged-restricted"): Caller => ({
  uid,
  claims: { firmId, role, clearanceLevel },
})

const PARTNER = caller("d5-partner", FIRM, "partner")
const ASSOC = caller("d5-assoc", FIRM, "associate")
const CLERK = caller("d5-clerk", FIRM, "clerk")
const INTERN = caller("d5-intern", FIRM, "intern")
const CLIENT = caller("d5-client", FIRM, "client")
const NON_MEMBER = caller("d5-nonmember", FIRM, "partner")
const OTHER_PARTNER = caller("d5-other", OTHER, "partner")
const LOW = caller("d5-low", FIRM, "associate", "internal")

async function as(c: Caller) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", c.uid), { ...c.claims, active: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(c.uid, { ...c.claims, firebase }).firestore()
}

const pinRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  matterId: MATTER,
  sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  statuteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  sectionNumber: "489-F",
  asAt: "2015-03-01",
  createdBy: PARTNER.uid,
  classification: "internal",
  ...extra,
})

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: "sikander-d5-statutes-rules", firestore: { rules: RULES } })
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", MATTER), { firmId: FIRM, title: "M", classification: "internal" })
    for (const c of [PARTNER, ASSOC, CLERK, INTERN, CLIENT, LOW]) {
      await setDoc(doc(db, "matter_members", `${MATTER}_${c.uid}`), { firmId: FIRM, matterId: MATTER, userId: c.uid })
    }
    await setDoc(doc(db, "statute_pins", PIN), pinRow())
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

describe("statute_pins tenant isolation", () => {
  it("has a match block that forbids client writes", () => {
    expect(RULES).toMatch(/match \/statute_pins\/\{id\}/)
    const at = RULES.indexOf("match /statute_pins/{id}")
    const next = RULES.indexOf("match /", at + 1)
    const block = RULES.slice(at, next === -1 ? RULES.length : next)
    expect(block).toMatch(/allow create, update, delete: if false/)
    expect(block).toMatch(/isMember\(/)
    expect(block).toMatch(/sameFirm\(\)/)
  })

  it.each([
    ["partner", PARTNER],
    ["associate", ASSOC],
    ["clerk", CLERK],
    ["intern", INTERN],
  ])("%s member of the matter can read a pin of their firm", async (_role, who) => {
    await assertSucceeds(getDoc(doc(await as(who), "statute_pins", PIN)))
  })

  it("denies a same-firm partner who is not a member", async () => {
    await assertFails(getDoc(doc(await as(NON_MEMBER), "statute_pins", PIN)))
  })

  it("denies another firm's partner", async () => {
    await assertFails(getDoc(doc(await as(OTHER_PARTNER), "statute_pins", PIN)))
  })

  it("denies a client even when listed as a member", async () => {
    await assertFails(getDoc(doc(await as(CLIENT), "statute_pins", PIN)))
  })

  it("denies a member below the row's classification", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "statute_pins", "privileged-pin"), pinRow({ classification: "privileged" }))
    })
    await assertFails(getDoc(doc(await as(LOW), "statute_pins", "privileged-pin")))
  })

  it("denies every client SDK write", async () => {
    const db = await as(PARTNER)
    await assertFails(setDoc(doc(db, "statute_pins", "new-pin"), pinRow()))
    await assertFails(updateDoc(doc(db, "statute_pins", PIN), { asAt: "2016-01-01" }))
    await assertFails(deleteDoc(doc(db, "statute_pins", PIN)))
  })
})
