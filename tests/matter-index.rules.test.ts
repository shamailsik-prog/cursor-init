/**
 * Module 17 first slice stores no index rows. Client writes to matter_indexes stay denied.
 * Documents and draft_versions remain tenant-isolated for the reads the indexer uses.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("matter index rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-matter-index",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), {
        firmId: "firm-a",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "associate"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "other"), {
        firmId: "firm-b",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "associate",
      })
      await setDoc(doc(db, "documents", "doc-internal"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "internal",
        contentHash: "ab".repeat(32),
      })
      await setDoc(doc(db, "documents", "doc-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "privileged",
        contentHash: "cd".repeat(32),
      })
      await setDoc(doc(db, "drafts", "draft-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        title: "Petition",
        currentVersion: 1,
      })
      await setDoc(doc(db, "draft_versions", "draft-1_1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        draftId: "draft-1",
        classification: "confidential",
        title: "Petition",
        body: "Synthetic body.",
      })
      await setDoc(doc(db, "matter_indexes", "idx-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  const asUser = (uid: string, firmId: string, role: string, clearanceLevel: string) =>
    env.authenticatedContext(uid, { firmId, role, clearanceLevel }).firestore()

  it("lets a cleared matter member read the source document and draft version", async () => {
    const db = asUser("partner", "firm-a", "partner", "privileged-restricted")
    await assertSucceeds(getDoc(doc(db, "documents", "doc-internal")))
    await assertSucceeds(getDoc(doc(db, "draft_versions", "draft-1_1")))
  })

  it("denies an associate reading a privileged document", async () => {
    const db = asUser("associate", "firm-a", "associate", "confidential")
    await assertFails(getDoc(doc(db, "documents", "doc-priv")))
  })

  it("denies another firm reading the matter document or draft version", async () => {
    const db = asUser("other", "firm-b", "partner", "privileged-restricted")
    await assertFails(getDoc(doc(db, "documents", "doc-internal")))
    await assertFails(getDoc(doc(db, "draft_versions", "draft-1_1")))
  })

  it("denies every client read or write of matter_indexes", async () => {
    const db = asUser("partner", "firm-a", "partner", "privileged-restricted")
    await assertFails(getDoc(doc(db, "matter_indexes", "idx-1")))
    await assertFails(
      setDoc(doc(db, "matter_indexes", "idx-2"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
      })
    )
  })
})
