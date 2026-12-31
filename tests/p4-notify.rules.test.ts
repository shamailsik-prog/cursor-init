/**
 * P4 Notification Centre: tenant isolation, recipient, clearance, server-only writes.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("p4 notification rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-p4-notify",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "assoc"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "intern"), {
        firmId: "firm-a",
        role: "intern",
        clearanceLevel: "internal",
        active: true,
      })
      await setDoc(doc(db, "users", "peer"), {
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
      await setDoc(doc(db, "users", "client"), {
        firmId: "firm-a",
        role: "client",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "books"), {
        firmId: "firm-a",
        role: "accounts",
        clearanceLevel: "internal",
        active: true,
      })
      await setDoc(doc(db, "users", "loner"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "users", "paused"), {
        firmId: "firm-a",
        role: "associate",
        clearanceLevel: "confidential",
        active: true,
      })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matters", "matter-priv"), { firmId: "firm-a", classification: "privileged", title: "MP" })
      await setDoc(doc(db, "matter_members", "matter-1_assoc"), { firmId: "firm-a", matterId: "matter-1", userId: "assoc" })
      await setDoc(doc(db, "matter_members", "matter-1_paused"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "paused",
        active: false,
      })
      await setDoc(doc(db, "matter_members", "matter-priv_assoc"), {
        firmId: "firm-a",
        matterId: "matter-priv",
        userId: "assoc",
      })
      await setDoc(doc(db, "p4_notifications", "note-own"), {
        firmId: "firm-a",
        userId: "assoc",
        matterId: "matter-1",
        classification: "confidential",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-peer"), {
        firmId: "firm-a",
        userId: "peer",
        matterId: "matter-1",
        classification: "confidential",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-priv"), {
        firmId: "firm-a",
        userId: "intern",
        matterId: "matter-priv",
        classification: "privileged",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-unlabelled"), {
        firmId: "firm-a",
        userId: "assoc",
        matterId: "matter-1",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-loner"), {
        firmId: "firm-a",
        userId: "loner",
        matterId: "matter-1",
        classification: "confidential",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-paused"), {
        firmId: "firm-a",
        userId: "paused",
        matterId: "matter-1",
        classification: "confidential",
        read: false,
      })
      await setDoc(doc(db, "p4_notifications", "note-client"), {
        firmId: "firm-a",
        userId: "client",
        matterId: "matter-1",
        classification: "confidential",
        read: false,
      })
      await setDoc(doc(db, "p4_channel_prefs", "firm-a_client"), {
        firmId: "firm-a",
        userId: "client",
        channels: { in_app: true },
        timezone: "Asia/Karachi",
      })
      await setDoc(doc(db, "p4_channel_prefs", "firm-a_assoc"), {
        firmId: "firm-a",
        userId: "assoc",
        channels: { in_app: true },
        timezone: "Asia/Karachi",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  function asUser(uid: string, firmId: string, role: string, clearanceLevel: string) {
    return env.authenticatedContext(uid, { firmId, role, clearanceLevel }).firestore()
  }

  it("lets the recipient read their own labelled notice and refuses peers, other firms, writes and missing labels", async () => {
    const assoc = asUser("assoc", "firm-a", "associate", "confidential")
    await assertSucceeds(getDoc(doc(assoc, "p4_notifications", "note-own")))
    await assertFails(getDoc(doc(assoc, "p4_notifications", "note-peer")))
    await assertFails(getDoc(doc(assoc, "p4_notifications", "note-unlabelled")))
    await assertFails(updateDoc(doc(assoc, "p4_notifications", "note-own"), { read: true }))
    await assertFails(setDoc(doc(assoc, "p4_notifications", "forged"), { firmId: "firm-a", userId: "assoc" }))

    const intern = asUser("intern", "firm-a", "intern", "internal")
    await assertFails(getDoc(doc(intern, "p4_notifications", "note-priv")))

    const other = asUser("other", "firm-b", "partner", "privileged-restricted")
    await assertFails(getDoc(doc(other, "p4_notifications", "note-own")))

    const loner = asUser("loner", "firm-a", "associate", "confidential")
    let lonerDenied = false
    try {
      await getDoc(doc(loner, "p4_notifications", "note-loner"))
    } catch {
      lonerDenied = true
    }
    expect(lonerDenied).toBe(true)

    const paused = asUser("paused", "firm-a", "associate", "confidential")
    await assertFails(getDoc(doc(paused, "p4_notifications", "note-paused")))

    const client = asUser("client", "firm-a", "client", "confidential")
    await assertFails(getDoc(doc(client, "p4_notifications", "note-client")))
    const books = asUser("books", "firm-a", "accounts", "internal")
    await assertFails(getDoc(doc(books, "p4_notifications", "note-own")))
  })

  it("lets a user read only their own channel prefs and refuses client writes", async () => {
    const assoc = asUser("assoc", "firm-a", "associate", "confidential")
    await assertSucceeds(getDoc(doc(assoc, "p4_channel_prefs", "firm-a_assoc")))
    const peer = asUser("peer", "firm-a", "associate", "confidential")
    await assertFails(getDoc(doc(peer, "p4_channel_prefs", "firm-a_assoc")))
    await assertFails(setDoc(doc(assoc, "p4_channel_prefs", "firm-a_assoc"), { firmId: "firm-a", userId: "assoc" }))
    const client = asUser("client", "firm-a", "client", "confidential")
    await assertFails(getDoc(doc(client, "p4_channel_prefs", "firm-a_client")))
  })
})
