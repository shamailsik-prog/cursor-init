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
 * Module 25/30: contracts are matter-bound like drafts (author + member + clearance +
 * matter firm match). Firm templates are firm-level (author + clearance). All writes
 * are Cloud Functions only.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")

const FIRM = "cm-firm"
const OTHER_FIRM = "cm-firm-b"
const MATTER = "cm-matter"
const RAISED = "cm-matter-raised"
const MAX = "privileged-restricted"

type Caller = { uid: string; claims: Record<string, unknown> }
const caller = (uid: string, firmId: string, role: string, clearanceLevel = MAX): Caller => ({
  uid,
  claims: { firmId, role, clearanceLevel },
})

const PARTNER = caller("cm-partner", FIRM, "partner")
const ASSOC = caller("cm-assoc", FIRM, "associate")
const CLERK = caller("cm-clerk", FIRM, "clerk")
const INTERN = caller("cm-intern", FIRM, "intern")
const CLIENT = caller("cm-client", FIRM, "client")
const ACCOUNTS = caller("cm-accounts", FIRM, "accounts")
const NON_MEMBER = caller("cm-nonmember", FIRM, "partner")
const LOW_CLEARANCE = caller("cm-low", FIRM, "associate", "internal")
const FIRM_B_PARTNER = caller("cm-b-partner", OTHER_FIRM, "partner")
const MEMBERS = [PARTNER, ASSOC, CLERK, INTERN, CLIENT, ACCOUNTS, LOW_CLEARANCE]
const READERS = [PARTNER, ASSOC, CLERK]

async function as(c: Caller) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", c.uid), { ...c.claims, active: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(c.uid, { ...c.claims, firebase }).firestore()
}

const contractRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  matterId: MATTER,
  contractTypeId: "nda",
  title: "Mutual NDA",
  classification: "internal",
  currentVersion: 1,
  currentBodySha256: "0".repeat(64),
  assembledBody: "[SYNTHETIC SAMPLE]",
  createdBy: PARTNER.uid,
  ...extra,
})

const versionRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  matterId: MATTER,
  contractId: "c1",
  version: 1,
  title: "Mutual NDA",
  assembledBody: "[SYNTHETIC SAMPLE]",
  classification: "internal",
  createdBy: PARTNER.uid,
  ...extra,
})

const templateRow = (extra: Record<string, unknown> = {}) => ({
  firmId: FIRM,
  name: "House parties",
  clauseTypeId: "parties",
  classification: "internal",
  currentVersion: 1,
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
  testEnv = await initializeTestEnvironment({ projectId: "sikander-cm-rules", firestore: { rules: RULES } })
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
    await setDoc(doc(db, "contracts", "cRaised"), contractRow({ matterId: RAISED }))
    await setDoc(doc(db, "contract_versions", "cRaised_1"), versionRow({ matterId: RAISED, contractId: "cRaised" }))
    await setDoc(doc(db, "contracts", "c1"), contractRow())
    await setDoc(doc(db, "contract_versions", "c1_1"), versionRow())
    await setDoc(doc(db, "firm_templates", "t1"), templateRow())
    await setDoc(doc(db, "firm_template_versions", "t1_1"), {
      firmId: FIRM,
      templateId: "t1",
      version: 1,
      body: "style {{partyA}}",
      classification: "internal",
      createdBy: PARTNER.uid,
    })
    await setDoc(doc(db, "firm_templates", "tSecret"), templateRow({ classification: "privileged" }))
    await setDoc(doc(db, "agreement_briefs", "b1"), {
      firmId: FIRM,
      matterId: MATTER,
      agreementTypeId: "nda",
      title: "NDA brief",
      classification: "internal",
      createdBy: PARTNER.uid,
    })
    await setDoc(doc(db, "agreement_briefs", "bRaised"), {
      firmId: FIRM,
      matterId: RAISED,
      agreementTypeId: "spa",
      title: "SPA brief",
      classification: "privileged",
      createdBy: PARTNER.uid,
    })
  })
})

afterAll(async () => {
  await testEnv?.cleanup()
})

describe("firestore.rules names the contract and template collections", () => {
  it.each(["contracts", "contract_versions", "agreement_briefs"])(
    "%s: reads need an author role, membership and clearance on the row and the matter; writes are false",
    (name) => {
      const text = block(name)
      const read = /allow read: if ([^;]+);/.exec(text)?.[1] ?? ""
      expect(read).toMatch(/^sameFirm\(\) && /)
      expect(read).toMatch(/\bisAuthor\(\)/)
      expect(read).toMatch(/\bisMember\(resource\.data\.matterId\)/)
      expect(read).toMatch(/cleared\(resource\.data\.classification\)/)
      expect(read).toMatch(/cleared\(get\(\/databases\/\$\(database\)\/documents\/matters\/\$\(resource\.data\.matterId\)\)\.data\.classification\)/)
      const writes = [...text.matchAll(/allow ((?:create|update|delete|write)[a-z, ]*):\s*if ([^;]+);/g)]
      expect(writes.map((m) => m[2]!.trim())).toEqual(writes.map(() => "false"))
    }
  )

  it.each(["firm_templates", "firm_template_versions"])("%s: reads need an author role and clearance; writes are false", (name) => {
    const text = block(name)
    const read = /allow read: if ([^;]+);/.exec(text)?.[1] ?? ""
    expect(read).toMatch(/^sameFirm\(\) && /)
    expect(read).toMatch(/\bisAuthor\(\)/)
    expect(read).toMatch(/cleared\(resource\.data\.classification\)/)
    expect(read).not.toMatch(/isMember/)
    const writes = [...text.matchAll(/allow ((?:create|update|delete|write)[a-z, ]*):\s*if ([^;]+);/g)]
    expect(writes.map((m) => m[2]!.trim())).toEqual(writes.map(() => "false"))
  })
})

describe("contracts: readable by a cleared author member, writable by no client", () => {
  it("a partner, associate and clerk member read a contract and its versions", async () => {
    for (const c of READERS) {
      const db = await as(c)
      await assertSucceeds(getDoc(doc(db, "contracts", "c1")))
      await assertSucceeds(getDoc(doc(db, "contract_versions", "c1_1")))
    }
  })

  it("an intern member is denied", async () => {
    const db = await as(INTERN)
    await assertFails(getDoc(doc(db, "contracts", "c1")))
    await assertFails(getDoc(doc(db, "contract_versions", "c1_1")))
    const listing = (d: Awaited<ReturnType<typeof as>>) =>
      getDocs(query(collection(d, "contracts"), where("firmId", "==", FIRM), where("matterId", "==", MATTER), where("classification", "==", "internal")))
    await assertSucceeds(listing(await as(CLERK)))
    await assertFails(listing(db))
  })

  it("an internal-cleared member cannot read a contract of a matter raised to privileged", async () => {
    const low = await as(LOW_CLEARANCE)
    await assertFails(getDoc(doc(low, "contracts", "cRaised")))
    await assertFails(getDoc(doc(low, "contract_versions", "cRaised_1")))
    await assertSucceeds(getDoc(doc(await as(ASSOC), "contracts", "cRaised")))
  })

  it("another firm and a non-member are denied; client writes fail", async () => {
    await assertFails(getDoc(doc(await as(FIRM_B_PARTNER), "contracts", "c1")))
    await assertFails(getDoc(doc(await as(NON_MEMBER), "contracts", "c1")))
    const db = await as(ASSOC)
    await assertFails(setDoc(doc(db, "contracts", "forged"), contractRow()))
    await assertFails(updateDoc(doc(db, "contracts", "c1"), { title: "hijack" }))
    await assertFails(deleteDoc(doc(db, "contracts", "c1")))
  })
})

describe("agreement_briefs: readable by a cleared author member, writable by no client", () => {
  it("a partner, associate and clerk member read a brief", async () => {
    for (const c of READERS) {
      await assertSucceeds(getDoc(doc(await as(c), "agreement_briefs", "b1")))
    }
  })

  it("an intern, another firm, a non-member and a low-clearance read of a raised brief are denied; writes fail", async () => {
    await assertFails(getDoc(doc(await as(INTERN), "agreement_briefs", "b1")))
    await assertFails(getDoc(doc(await as(FIRM_B_PARTNER), "agreement_briefs", "b1")))
    await assertFails(getDoc(doc(await as(NON_MEMBER), "agreement_briefs", "b1")))
    await assertFails(getDoc(doc(await as(LOW_CLEARANCE), "agreement_briefs", "bRaised")))
    await assertSucceeds(getDoc(doc(await as(ASSOC), "agreement_briefs", "bRaised")))
    const db = await as(ASSOC)
    await assertFails(
      setDoc(doc(db, "agreement_briefs", "forged"), {
        firmId: FIRM,
        matterId: MATTER,
        agreementTypeId: "nda",
        classification: "internal",
      })
    )
    await assertFails(updateDoc(doc(db, "agreement_briefs", "b1"), { title: "hijack" }))
    await assertFails(deleteDoc(doc(db, "agreement_briefs", "b1")))
  })
})

describe("firm_templates: readable by a cleared author of the firm, writable by no client", () => {
  it("a partner, associate and clerk read a firm template", async () => {
    for (const c of READERS) {
      const db = await as(c)
      await assertSucceeds(getDoc(doc(db, "firm_templates", "t1")))
      await assertSucceeds(getDoc(doc(db, "firm_template_versions", "t1_1")))
    }
  })

  it("interns, other firms, and low clearance on a privileged template are denied; writes fail", async () => {
    await assertFails(getDoc(doc(await as(INTERN), "firm_templates", "t1")))
    await assertFails(getDoc(doc(await as(FIRM_B_PARTNER), "firm_templates", "t1")))
    await assertFails(getDoc(doc(await as(LOW_CLEARANCE), "firm_templates", "tSecret")))
    const db = await as(PARTNER)
    await assertFails(setDoc(doc(db, "firm_templates", "forged"), templateRow()))
    await assertFails(updateDoc(doc(db, "firm_templates", "t1"), { name: "hijack" }))
    await assertFails(deleteDoc(doc(db, "firm_templates", "t1")))
  })
})
