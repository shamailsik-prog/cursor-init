/**
 * L11.1 draft_critiques: tenant isolation, clearance, live draft fold, kind allowlist.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { collection, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

function claims(firmId: string, role: string, clearanceLevel: string) {
  return { firmId, role, clearanceLevel }
}

describe("draft critique rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-draft-critique",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "clerk"), { firmId: "firm-a", role: "clerk", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "peer"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "inactive"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_clerk"), { firmId: "firm-a", matterId: "matter-1", userId: "clerk", active: true })
      await setDoc(doc(db, "matter_members", "matter-1_inactive"), { firmId: "firm-a", matterId: "matter-1", userId: "inactive", active: false })
      await setDoc(doc(db, "drafts", "draft-ok"), { firmId: "firm-a", matterId: "matter-1", classification: "confidential", title: "Ok", currentVersion: 1 })
      await setDoc(doc(db, "drafts", "draft-up"), { firmId: "firm-a", matterId: "matter-1", classification: "privileged", title: "Up", currentVersion: 1 })
      await setDoc(doc(db, "drafts", "draft-version-up"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        title: "Version up",
        currentVersion: 1,
      })
      await setDoc(doc(db, "drafts", "draft-version-bare"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
        title: "Version bare",
        currentVersion: 1,
      })
      await setDoc(doc(db, "draft_versions", "draft-ok_1"), { firmId: "firm-a", draftId: "draft-ok", version: 1, classification: "confidential" })
      await setDoc(doc(db, "draft_versions", "draft-up_1"), { firmId: "firm-a", draftId: "draft-up", version: 1, classification: "privileged" })
      await setDoc(doc(db, "draft_versions", "draft-version-up_1"), {
        firmId: "firm-a",
        draftId: "draft-version-up",
        version: 1,
        classification: "privileged",
      })
      await setDoc(doc(db, "draft_versions", "draft-version-bare_1"), { firmId: "firm-a", draftId: "draft-version-bare", version: 1 })
      await setDoc(doc(db, "draft_critiques", "c-paste"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "paste",
        classification: "confidential",
        draftId: null,
      })
      await setDoc(doc(db, "draft_critiques", "c-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "paste",
        classification: "privileged",
        draftId: null,
      })
      await setDoc(doc(db, "draft_critiques", "c-unlabelled"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "paste",
        draftId: null,
      })
      await setDoc(doc(db, "draft_critiques", "c-nokind"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-emptykind"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-badkind"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "url",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-nomatter"), {
        firmId: "firm-a",
        kind: "paste",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-draft-ok"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "draft",
        draftId: "draft-ok",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-draft-up"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "draft",
        draftId: "draft-up",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-draft-version-up"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "draft",
        draftId: "draft-version-up",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-draft-version-bare"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "draft",
        draftId: "draft-version-bare",
        classification: "confidential",
      })
      await setDoc(doc(db, "draft_critiques", "c-draft-missing"), {
        firmId: "firm-a",
        matterId: "matter-1",
        kind: "draft",
        draftId: "draft-missing",
        classification: "confidential",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("lets a cleared member get a paste critique and denies unlabelled, unknown kind, and missing matter", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertSucceeds(getDoc(doc(db, "draft_critiques", "c-paste")))
    await assertFails(getDoc(doc(db, "draft_critiques", "c-unlabelled")))
    await assertFails(getDoc(doc(db, "draft_critiques", "c-nokind")))
    await assertFails(getDoc(doc(db, "draft_critiques", "c-emptykind")))
    await assertFails(getDoc(doc(db, "draft_critiques", "c-badkind")))
    await assertFails(getDoc(doc(db, "draft_critiques", "c-nomatter")))
  })

  it("denies above-clearance, non-member, cross-firm, and intern reads", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(associate, "draft_critiques", "c-priv")))
    const peer = env.authenticatedContext("peer", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(peer, "draft_critiques", "c-paste")))
    const other = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(other, "draft_critiques", "c-paste")))
    const intern = env.authenticatedContext("intern", claims("firm-a", "intern", "internal")).firestore()
    await assertFails(getDoc(doc(intern, "draft_critiques", "c-paste")))
    const inactive = env.authenticatedContext("inactive", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(inactive, "draft_critiques", "c-paste")))
  })

  it("folds the live draft label on get and denies a missing draft", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertSucceeds(getDoc(doc(associate, "draft_critiques", "c-draft-ok")))
    await assertFails(getDoc(doc(associate, "draft_critiques", "c-draft-up")))
    await assertFails(getDoc(doc(associate, "draft_critiques", "c-draft-missing")))
    await assertFails(getDoc(doc(associate, "draft_critiques", "c-draft-version-up")))
    await assertFails(getDoc(doc(associate, "draft_critiques", "c-draft-version-bare")))
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "draft_critiques", "c-draft-up")))
    await assertSucceeds(getDoc(doc(partner, "draft_critiques", "c-draft-version-up")))
    await assertFails(getDoc(doc(partner, "draft_critiques", "c-draft-version-bare")))
  })

  it("denies a broad list and allows a kind-constrained paste/docx list of permitted rows", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDocs(query(collection(db, "draft_critiques"), where("firmId", "==", "firm-a"))))
    const allowed = await assertSucceeds(
      getDocs(
        query(
          collection(db, "draft_critiques"),
          where("firmId", "==", "firm-a"),
          where("kind", "in", ["paste", "docx"]),
          where("matterId", "==", "matter-1"),
          where("classification", "==", "confidential")
        )
      )
    )
    const ids = allowed.docs.map((row) => row.id)
    expect(ids).toContain("c-paste")
    expect(ids).not.toContain("c-priv")
    expect(ids).not.toContain("c-draft-ok")
    await assertFails(
      getDocs(query(collection(db, "draft_critiques"), where("firmId", "==", "firm-a"), where("kind", "==", "draft")))
    )
    const urlList = await getDocs(
      query(
        collection(db, "draft_critiques"),
        where("firmId", "==", "firm-a"),
        where("kind", "==", "url"),
        where("matterId", "==", "matter-1"),
        where("classification", "==", "confidential")
      )
    ).then(
      () => "allowed",
      () => "denied"
    )
    expect(urlList).toBe("denied")
    const emptyKindList = await getDocs(
      query(
        collection(db, "draft_critiques"),
        where("firmId", "==", "firm-a"),
        where("kind", "==", ""),
        where("matterId", "==", "matter-1"),
        where("classification", "==", "confidential")
      )
    ).then(
      () => "allowed",
      () => "denied"
    )
    expect(emptyKindList).toBe("denied")
    const pasteOnly = await assertSucceeds(
      getDocs(
        query(
          collection(db, "draft_critiques"),
          where("firmId", "==", "firm-a"),
          where("kind", "==", "paste"),
          where("matterId", "==", "matter-1"),
          where("classification", "==", "confidential")
        )
      )
    )
    expect(pasteOnly.docs.map((row) => row.id)).toEqual(["c-paste"])
  })

  it("denies client writes", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(setDoc(doc(db, "draft_critiques", "c-new"), { firmId: "firm-a", classification: "internal", kind: "paste", matterId: "matter-1" }))
  })
})
