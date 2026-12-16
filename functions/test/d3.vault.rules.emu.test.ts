import { readFileSync } from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore"
import { EMULATORS } from "./emu"

describe.skipIf(!EMULATORS)("vault firestore rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-vault-rules",
      firestore: {
        rules: readFileSync(path.resolve(__dirname, "../../firestore.rules"), "utf8"),
        host,
        port: Number(port),
      },
    })
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firmA"), { name: "A", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firmB"), { name: "B", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "matters", "m1"), { firmId: "firmA", classification: "internal", title: "Synthetic" })
      await setDoc(doc(db, "matter_members", "m1_partnerA"), { firmId: "firmA", matterId: "m1", userId: "partnerA" })
      await setDoc(doc(db, "matter_members", "m1_internA"), { firmId: "firmA", matterId: "m1", userId: "internA" })
      await setDoc(doc(db, "users", "partnerA"), {
        firmId: "firmA",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "internA"), {
        firmId: "firmA",
        role: "intern",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "partnerB"), {
        firmId: "firmB",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "documents", "doc1"), { firmId: "firmA", matterId: "m1", classification: "internal" })
      await setDoc(doc(db, "documents", "docHigh"), {
        firmId: "firmA",
        matterId: "m1",
        classification: "privileged-restricted",
      })
      await setDoc(doc(db, "users", "partnerC"), {
        firmId: "firmA",
        role: "partner",
        clearanceLevel: "privileged-restricted",
        active: true,
      })
      await setDoc(doc(db, "users", "associateLow"), {
        firmId: "firmA",
        role: "associate",
        clearanceLevel: "internal",
        active: true,
      })
      await setDoc(doc(db, "matter_members", "m1_associateLow"), {
        firmId: "firmA",
        matterId: "m1",
        userId: "associateLow",
      })
      const row = { firmId: "firmA", matterId: "m1", classification: "internal", documentId: "doc1" }
      await setDoc(doc(db, "document_vault_meta", "doc1"), { ...row, labels: ["Exhibit"], title: "Memo", filename: "memo.pdf" })
      await setDoc(doc(db, "document_vault_meta", "docHigh"), {
        ...row,
        documentId: "docHigh",
        title: "Raised title",
        filename: "raised.pdf",
      })
      await setDoc(doc(db, "document_shares", "shareHigh"), { ...row, documentId: "docHigh", granteeId: "partnerA", grantedBy: "partnerA" })
      await setDoc(doc(db, "document_shares", "share1"), { ...row, granteeId: "partnerA", grantedBy: "partnerA" })
      await setDoc(doc(db, "document_vault_heads", "doc1"), { ...row, latest: 1 })
    })
  })

  afterAll(async () => {
    await env?.cleanup()
  })

  function authed(uid: string, firmId: string, role: string, clearanceLevel = "privileged-restricted") {
    return env
      .authenticatedContext(uid, {
        firmId,
        role,
        clearanceLevel,
        firebase: { sign_in_provider: "password" },
      })
      .firestore()
  }

  it("lets a matter partner read metadata and shares, and refuses everyone else", async () => {
    const partner = authed("partnerA", "firmA", "partner")
    await assertSucceeds(getDoc(doc(partner, "document_vault_meta", "doc1")))
    await assertSucceeds(getDoc(doc(partner, "document_shares", "share1")))
    await assertFails(getDoc(doc(partner, "document_vault_heads", "doc1")))
    await assertFails(
      setDoc(doc(partner, "document_vault_meta", "doc1"), {
        firmId: "firmA",
        matterId: "m1",
        classification: "internal",
        labels: ["forged"],
      })
    )
    const intern = authed("internA", "firmA", "intern")
    await assertFails(getDoc(doc(intern, "document_vault_meta", "doc1")))
    await assertFails(getDoc(doc(intern, "document_shares", "share1")))
    const other = authed("partnerB", "firmB", "partner")
    await assertFails(getDoc(doc(other, "document_vault_meta", "doc1")))
    await assertFails(getDoc(doc(other, "document_shares", "share1")))
  })

  it("refuses a member forging a version and a non-member planting one on their own matter", async () => {
    const partner = authed("partnerA", "firmA", "partner")
    const forged = {
      firmId: "firmA",
      documentId: "doc1",
      matterId: "m1",
      classification: "internal",
      version: 2,
      createdBy: "partnerA",
      note: "Partner-approved final",
      storagePath: "inline",
      contentBase64: "Zm9yZ2Vk",
    }
    await assertFails(setDoc(doc(partner, "document_versions", "doc1_2"), forged))
    await assertFails(updateDoc(doc(partner, "document_versions", "doc1_2"), { note: "rewritten" }))
    await assertFails(deleteDoc(doc(partner, "document_versions", "doc1_2")))
    const outsider = authed("partnerB", "firmB", "partner")
    await assertFails(
      setDoc(doc(outsider, "document_versions", "doc1_3"), {
        ...forged,
        firmId: "firmB",
        matterId: "their-matter",
        createdBy: "partnerB",
        note: "planted",
      })
    )
    await assertFails(setDoc(doc(partner, "document_vault_heads", "doc1"), { firmId: "firmA", latest: 9 }))
    await assertFails(deleteDoc(doc(partner, "document_shares", "share1")))
    await assertFails(deleteDoc(doc(partner, "document_vault_meta", "doc1")))
  })

  it("hides a raised document's title from the old clearance and from a non-member", async () => {
    const partner = authed("partnerA", "firmA", "partner")
    await assertSucceeds(getDoc(doc(partner, "document_vault_meta", "docHigh")))
    await assertSucceeds(getDoc(doc(partner, "document_shares", "shareHigh")))
    const low = authed("associateLow", "firmA", "associate", "internal")
    await assertFails(getDoc(doc(low, "document_vault_meta", "docHigh")))
    await assertFails(getDoc(doc(low, "document_shares", "shareHigh")))
    const outsider = authed("partnerC", "firmA", "partner")
    await assertFails(getDoc(doc(outsider, "document_vault_meta", "doc1")))
    await assertFails(getDoc(doc(outsider, "document_shares", "share1")))
  })

  it("denies a retired document's meta and share rows and still reads a live document", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "documents", "docRetired"), {
        firmId: "firmA",
        matterId: "m1",
        classification: "internal",
        deleted: true,
      })
      await setDoc(doc(db, "document_vault_meta", "docRetired"), {
        firmId: "firmA",
        matterId: "m1",
        classification: "internal",
        documentId: "docRetired",
        title: "Retired caption",
        filename: "retired.pdf",
        labels: ["Exhibit"],
      })
      await setDoc(doc(db, "document_shares", "shareRetired"), {
        firmId: "firmA",
        matterId: "m1",
        classification: "internal",
        documentId: "docRetired",
        granteeId: "partnerA",
        grantedBy: "partnerA",
      })
    })
    const partner = authed("partnerA", "firmA", "partner")
    await assertFails(getDoc(doc(partner, "document_vault_meta", "docRetired")))
    await assertFails(getDoc(doc(partner, "document_shares", "shareRetired")))
    await assertSucceeds(getDoc(doc(partner, "document_vault_meta", "doc1")))
    await assertSucceeds(getDoc(doc(partner, "document_shares", "share1")))
  })
})
