import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, setLogLevel, updateDoc, where } from "firebase/firestore"

/**
 * Module 26: contract reviews are matter-bound like contracts (author + member +
 * clearance + matter firm match). Writes are Cloud Functions only.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")

const FIRM = "cr-firm"
const OTHER_FIRM = "cr-firm-b"
const MATTER = "cr-matter"
const RAISED = "cr-matter-raised"
const TOMB = "cr-matter-tomb"
const MAX = "privileged-restricted"

type Caller = { uid: string; claims: Record<string, unknown> }
const caller = (uid: string, firmId: string, role: string, clearanceLevel = MAX): Caller => ({
  uid,
  claims: { firmId, role, clearanceLevel },
})

const PARTNER = caller("cr-partner", FIRM, "partner")
const ASSOC = caller("cr-assoc", FIRM, "associate")
const CLERK = caller("cr-clerk", FIRM, "clerk")
const INTERN = caller("cr-intern", FIRM, "intern")
const CLIENT = caller("cr-client", FIRM, "client")
const ACCOUNTS = caller("cr-accounts", FIRM, "accounts")
const NON_MEMBER = caller("cr-nonmember", FIRM, "partner")
const LOW_CLEARANCE = caller("cr-low", FIRM, "associate", "internal")
const FIRM_B_PARTNER = caller("cr-b-partner", OTHER_FIRM, "partner")
const MEMBERS = [PARTNER, ASSOC, CLERK, INTERN, CLIENT, ACCOUNTS, LOW_CLEARANCE]
const READERS = [PARTNER, ASSOC, CLERK]

async function as(c: Caller) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", c.uid), { ...c.claims, active: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(c.uid, { ...c.claims, firebase }).firestore()
}

const reviewRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  matterId: MATTER,
  title: "Third-party NDA",
  classification: "internal",
  currentVersion: 1,
  sourceSha256: "0".repeat(64),
  createdBy: PARTNER.uid,
  ...extra,
})

const versionRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  matterId: MATTER,
  reviewId: "r1",
  version: 1,
  title: "Third-party NDA",
  classification: "internal",
  createdBy: PARTNER.uid,
  ...extra,
})

function block(name: string): string {
  const at = RULES.indexOf(`match /${name}/{`)
  expect(at, `no match block for ${name}`).toBeGreaterThanOrEqual(0)
  const next = RULES.indexOf("match /", at + 1)
  return RULES.slice(at, next === -1 ? RULES.length : next)
}

beforeAll(async () => {
  setLogLevel("silent")
  testEnv = await initializeTestEnvironment({ projectId: "sikander-cr-rules", firestore: { rules: RULES } })
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", MATTER), { firmId: FIRM, title: "M", classification: "internal" })
    for (const c of MEMBERS) {
      await setDoc(doc(db, "matter_members", `${MATTER}_${c.uid}`), { firmId: FIRM, matterId: MATTER, userId: c.uid })
    }
    await setDoc(doc(db, "matters", RAISED), { firmId: FIRM, title: "Raised", classification: "privileged" })
    for (const c of [ASSOC, CLERK, LOW_CLEARANCE]) {
      await setDoc(doc(db, "matter_members", `${RAISED}_${c.uid}`), { firmId: FIRM, matterId: RAISED, userId: c.uid })
    }
    await setDoc(doc(db, "contract_reviews", "rRaised"), reviewRow({ matterId: RAISED }))
    await setDoc(doc(db, "contract_review_versions", "rRaised_1"), versionRow({ matterId: RAISED, reviewId: "rRaised" }))
    await setDoc(doc(db, "contract_reviews", "r1"), reviewRow())
    await setDoc(doc(db, "contract_review_versions", "r1_1"), versionRow())
    await setDoc(doc(db, "matters", TOMB), { firmId: FIRM, title: "Tomb", classification: "internal" })
    for (const c of READERS) {
      await setDoc(doc(db, "matter_members", `${TOMB}_${c.uid}`), { firmId: FIRM, matterId: TOMB, userId: c.uid })
    }
    await setDoc(doc(db, "matter_tombstones", TOMB), { firmId: FIRM, matterId: TOMB })
    await setDoc(doc(db, "contract_reviews", "rTomb"), reviewRow({ matterId: TOMB }))
    await setDoc(doc(db, "contract_review_versions", "rTomb_1"), versionRow({ matterId: TOMB, reviewId: "rTomb" }))
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

describe("firestore.rules names the contract review collections", () => {
  it.each(["contract_reviews", "contract_review_versions"])(
    "%s: get needs membership, clearance and notDeleted; list keeps the previous shape; writes are false",
    (name) => {
      const text = block(name)
      const get = /allow get: if ([^;]+);/.exec(text)?.[1] ?? ""
      const list = /allow list: if ([^;]+);/.exec(text)?.[1] ?? ""
      expect(get).toMatch(/^sameFirm\(\) && /)
      expect(get).toMatch(/\bisAuthor\(\)/)
      expect(get).toMatch(/\bisMember\(resource\.data\.matterId\)/)
      expect(get).toMatch(/cleared\(resource\.data\.classification\)/)
      expect(get).toMatch(/cleared\(get\(\/databases\/\$\(database\)\/documents\/matters\/\$\(resource\.data\.matterId\)\)\.data\.classification\)/)
      expect(get).toMatch(/notDeleted\(resource\.data\.matterId\)/)
      expect(list).toMatch(/^sameFirm\(\) && /)
      expect(list).toMatch(/\bisAuthor\(\)/)
      expect(list).toMatch(/\bisMember\(resource\.data\.matterId\)/)
      expect(list).not.toMatch(/notDeleted/)
      const writes = [...text.matchAll(/allow ((?:create|update|delete|write)[a-z, ]*):\s*if ([^;]+);/g)]
      expect(writes.map((m) => m[2]!.trim())).toEqual(writes.map(() => "false"))
    }
  )
})

describe("contract reviews: readable by a cleared author member, writable by no client", () => {
  it("a partner, associate and clerk member read a review and its versions", async () => {
    for (const c of READERS) {
      const db = await as(c)
      await assertSucceeds(getDoc(doc(db, "contract_reviews", "r1")))
      await assertSucceeds(getDoc(doc(db, "contract_review_versions", "r1_1")))
    }
  })

  it("an intern, client and accounts member cannot read", async () => {
    for (const c of [INTERN, CLIENT, ACCOUNTS]) {
      await assertFails(getDoc(doc(await as(c), "contract_reviews", "r1")))
    }
  })

  it("a list constrained by firm, matter and classification succeeds for a cleared member", async () => {
    const d = await as(PARTNER)
    await assertSucceeds(
      getDocs(
        query(
          collection(d, "contract_reviews"),
          where("firmId", "==", FIRM),
          where("matterId", "==", MATTER),
          where("classification", "==", "internal")
        )
      )
    )
  })

  it("a low-clearance member cannot read a raised review; an associate member can", async () => {
    const low = await as(LOW_CLEARANCE)
    await assertFails(getDoc(doc(low, "contract_reviews", "rRaised")))
    await assertSucceeds(getDoc(doc(await as(ASSOC), "contract_reviews", "rRaised")))
  })

  it("another firm, a non-member, and every client write are refused", async () => {
    await assertFails(getDoc(doc(await as(FIRM_B_PARTNER), "contract_reviews", "r1")))
    await assertFails(getDoc(doc(await as(NON_MEMBER), "contract_reviews", "r1")))
    const db = await as(PARTNER)
    await assertFails(setDoc(doc(db, "contract_reviews", "forged"), reviewRow()))
    await assertFails(updateDoc(doc(db, "contract_reviews", "r1"), { title: "hijack" }))
    await assertFails(deleteDoc(doc(db, "contract_reviews", "r1")))
  })

  it("get_tomb: a member cannot read a review whose matter is tombstoned", async () => {
    const db = await as(PARTNER)
    await assertSucceeds(getDoc(doc(db, "contract_reviews", "r1")))
    await assertFails(getDoc(doc(db, "contract_reviews", "rTomb")))
    await assertFails(getDoc(doc(db, "contract_review_versions", "rTomb_1")))
  })
})
