/**
 * L11.3 stores no cross-exam rows. Existing source collections stay tenant-isolated.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { collection, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("L11.3 cross-exam source collection rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-l113-cross-exam",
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
      await setDoc(doc(db, "matter_members", "matter-1_partner"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "partner",
        role: "partner",
        active: true,
      })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "associate",
        role: "associate",
        active: true,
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
      await setDoc(doc(db, "ocr_texts", "ocr-internal"), {
        firmId: "firm-a",
        documentId: "doc-internal",
        matterId: "matter-1",
        classification: "internal",
        text: "Synthetic statement 12/01/2024.",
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
        body: "Synthetic body 11/01/2024.",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  const asUser = (uid: string, firmId: string, role: string, clearanceLevel: string) =>
    env.authenticatedContext(uid, { firmId, role, clearanceLevel }).firestore()

  it("lets a cleared matter member get the source document and draft version", async () => {
    const db = asUser("partner", "firm-a", "partner", "privileged-restricted")
    await assertSucceeds(getDoc(doc(db, "documents", "doc-internal")))
    await assertSucceeds(getDoc(doc(db, "draft_versions", "draft-1_1")))
  })

  it("denies an associate getting a privileged document", async () => {
    const db = asUser("associate", "firm-a", "associate", "confidential")
    await assertFails(getDoc(doc(db, "documents", "doc-priv")))
  })

  it("denies another firm getting documents, drafts and ocr_texts", async () => {
    const db = asUser("other", "firm-b", "partner", "privileged-restricted")
    await assertFails(getDoc(doc(db, "documents", "doc-internal")))
    await assertFails(getDoc(doc(db, "drafts", "draft-1")))
    await assertFails(getDoc(doc(db, "draft_versions", "draft-1_1")))
    await assertFails(getDoc(doc(db, "ocr_texts", "ocr-internal")))
  })

  it("denies a broad unconstrained list of documents to a cross-firm user", async () => {
    const db = asUser("other", "firm-b", "partner", "privileged-restricted")
    await assertFails(getDocs(collection(db, "documents")))
    await assertFails(getDocs(collection(db, "drafts")))
    await assertFails(getDocs(collection(db, "ocr_texts")))
  })

  it("denies a list constrained to the other firm's id", async () => {
    const db = asUser("other", "firm-b", "partner", "privileged-restricted")
    await assertFails(getDocs(query(collection(db, "documents"), where("firmId", "==", "firm-a"))))
    await assertFails(getDocs(query(collection(db, "drafts"), where("firmId", "==", "firm-a"))))
  })

  it("denies an associate's matter list that is not constrained to a cleared label", async () => {
    const db = asUser("associate", "firm-a", "associate", "confidential")
    await assertFails(
      getDocs(query(collection(db, "documents"), where("firmId", "==", "firm-a"), where("matterId", "==", "matter-1")))
    )
  })

  it("returns only internal documents on a label-constrained list", async () => {
    const db = asUser("associate", "firm-a", "associate", "confidential")
    const snap = await assertSucceeds(
      getDocs(
        query(
          collection(db, "documents"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("classification", "==", "internal")
        )
      )
    )
    expect(snap.docs.map((d) => d.id)).toEqual(["doc-internal"])
    await assertFails(
      getDocs(
        query(
          collection(db, "documents"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("classification", "==", "privileged")
        )
      )
    )
  })

  it("returns only the matter's drafts on a firm-matter-and-label constrained list", async () => {
    const db = asUser("associate", "firm-a", "associate", "confidential")
    const snap = await assertSucceeds(
      getDocs(
        query(
          collection(db, "drafts"),
          where("firmId", "==", "firm-a"),
          where("matterId", "==", "matter-1"),
          where("classification", "==", "confidential")
        )
      )
    )
    expect(snap.docs.map((d) => d.id)).toEqual(["draft-1"])
  })

  it("denies client writes of a stored cross-exam set", async () => {
    const db = asUser("partner", "firm-a", "partner", "privileged-restricted")
    await assertFails(
      setDoc(doc(db, "cross_exam_sets", "set-1"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
      })
    )
  })
})
