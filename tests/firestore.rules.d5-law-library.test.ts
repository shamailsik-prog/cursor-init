import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it, vi } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc, setLogLevel } from "firebase/firestore"

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "lib-firm"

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

  it("staff can read a same-firm bookmark; clients cannot", async () => {
    const id = "mark-1"
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "library_bookmarks", id), {
        firmId: FIRM,
        userId: "u1",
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
})