/**
 * Module 16: tenant isolation, clearance, matter membership, server-only writes.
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

describe("knowledge rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-knowledge",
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
      await setDoc(doc(db, "users", "inactive"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "peer"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matters", "matter-2"), { firmId: "firm-a", classification: "confidential", title: "M2" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "matter_members", "matter-1_clerk"), { firmId: "firm-a", matterId: "matter-1", userId: "clerk" })
      await setDoc(doc(db, "matter_members", "matter-1_inactive"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "inactive",
        active: false,
      })
      await setDoc(doc(db, "matter_members", "matter-2_partner"), { firmId: "firm-a", matterId: "matter-2", userId: "partner" })
      await setDoc(doc(db, "knowledge_sources", "src-firm"), {
        firmId: "firm-a",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: "internal",
        title: "DNA",
      })
      await setDoc(doc(db, "knowledge_sources", "src-priv"), {
        firmId: "firm-a",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: "privileged",
        title: "Secret DNA",
      })
      await setDoc(doc(db, "knowledge_sources", "src-matter"), {
        firmId: "firm-a",
        kind: "paste",
        scope: "matter",
        matterId: "matter-1",
        classification: "confidential",
        title: "Matter notes",
      })
      await setDoc(doc(db, "knowledge_sources", "src-unlabelled"), {
        firmId: "firm-a",
        scope: "firm",
        matterId: null,
        title: "No label",
      })
      await setDoc(doc(db, "knowledge_sources", "src-noscope"), {
        firmId: "firm-a",
        matterId: null,
        classification: "internal",
        title: "Missing scope",
      })
      await setDoc(doc(db, "knowledge_sources", "src-upgraded"), {
        firmId: "firm-a",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: "privileged",
        title: "Upgraded parent",
      })
      await setDoc(doc(db, "knowledge_sources", "src-nokind"), {
        firmId: "firm-a",
        scope: "firm",
        matterId: null,
        classification: "internal",
        title: "Absent kind",
      })
      await setDoc(doc(db, "knowledge_sources", "src-emptykind"), {
        firmId: "firm-a",
        kind: "",
        scope: "firm",
        matterId: null,
        classification: "internal",
        title: "Empty kind",
      })
      await setDoc(doc(db, "knowledge_sources", "src-badkind"), {
        firmId: "firm-a",
        kind: "url",
        scope: "firm",
        matterId: null,
        classification: "internal",
        title: "Unknown kind",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-nokind_0000"), {
        firmId: "firm-a",
        sourceId: "src-nokind",
        scope: "firm",
        matterId: null,
        classification: "internal",
        text: "Absent-kind chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-emptykind_0000"), {
        firmId: "firm-a",
        sourceId: "src-emptykind",
        scope: "firm",
        matterId: null,
        classification: "internal",
        text: "Empty-kind chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-badkind_0000"), {
        firmId: "firm-a",
        sourceId: "src-badkind",
        scope: "firm",
        matterId: null,
        classification: "internal",
        text: "Unknown-kind chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-firm_0000"), {
        firmId: "firm-a",
        sourceId: "src-firm",
        scope: "firm",
        matterId: null,
        classification: "internal",
        text: "Synthetic DNA chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-priv_0000"), {
        firmId: "firm-a",
        sourceId: "src-priv",
        scope: "firm",
        matterId: null,
        classification: "privileged",
        text: "Privileged chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-matter_0000"), {
        firmId: "firm-a",
        sourceId: "src-matter",
        scope: "matter",
        matterId: "matter-1",
        classification: "confidential",
        text: "Matter chunk",
      })
      await setDoc(doc(db, "knowledge_chunks", "src-upgraded_0000"), {
        firmId: "firm-a",
        sourceId: "src-upgraded",
        scope: "firm",
        matterId: null,
        classification: "confidential",
        text: "Stale confidential chunk",
      })
      await setDoc(doc(db, "knowledge_terms", "term-bail"), {
        firmId: "firm-a",
        term: "bail",
        chunkIds: ["src-firm_0000"],
      })
      await setDoc(doc(db, "drafts", "draft-conf"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "confidential",
      })
      await setDoc(doc(db, "drafts", "draft-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        classification: "privileged",
      })
      await setDoc(doc(db, "drafts", "draft-blank"), {
        firmId: "firm-a",
        matterId: "matter-1",
      })
      await setDoc(doc(db, "drafts", "draft-b"), {
        firmId: "firm-b",
        matterId: "matter-1",
        classification: "confidential",
      })
      const draftSources: Array<{ id: string; draftId: string | null }> = [
        { id: "src-draft-ok", draftId: "draft-conf" },
        { id: "src-draft-upgraded", draftId: "draft-priv" },
        { id: "src-draft-missing", draftId: "draft-gone" },
        { id: "src-draft-unlabelled", draftId: "draft-blank" },
        { id: "src-draft-xfirm", draftId: "draft-b" },
        { id: "src-draft-nodraftid", draftId: null },
      ]
      for (const row of draftSources) {
        await setDoc(doc(db, "knowledge_sources", row.id), {
          firmId: "firm-a",
          kind: "draft",
          scope: "matter",
          matterId: "matter-1",
          classification: "confidential",
          title: row.id,
          ...(row.draftId ? { draftId: row.draftId } : {}),
        })
        await setDoc(doc(db, "knowledge_chunks", `${row.id}_0000`), {
          firmId: "firm-a",
          sourceId: row.id,
          scope: "matter",
          matterId: "matter-1",
          classification: "confidential",
          text: "Draft chunk text",
        })
      }
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("partner reads firm-wide internal source and is denied the unlabelled row", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(db, "knowledge_sources", "src-firm")))
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-unlabelled")))
  })

  it("associate cannot read privileged source or chunk", async () => {
    const db = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-priv")))
    await assertFails(getDoc(doc(db, "knowledge_chunks", "src-priv_0000")))
    await assertSucceeds(getDoc(doc(db, "knowledge_chunks", "src-matter_0000")))
  })

  it("non-member cannot read a matter-bound source", async () => {
    const db = env.authenticatedContext("peer", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-matter")))
    await assertFails(getDoc(doc(db, "knowledge_chunks", "src-matter_0000")))
  })

  it("cross-firm partner cannot read firm A knowledge", async () => {
    const db = env.authenticatedContext("other", claims("firm-b", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-firm")))
    await assertFails(getDoc(doc(db, "knowledge_chunks", "src-firm_0000")))
  })

  it("intern cannot SDK-read knowledge even at internal clearance", async () => {
    const db = env.authenticatedContext("intern", claims("firm-a", "intern", "internal")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-firm")))
    await assertFails(getDoc(doc(db, "knowledge_chunks", "src-firm_0000")))
  })

  it("chunk read uses the live parent classification and explicit scope", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(associate, "knowledge_chunks", "src-upgraded_0000")))
    await assertFails(getDoc(doc(associate, "knowledge_sources", "src-noscope")))
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "knowledge_chunks", "src-upgraded_0000")))
    await assertFails(getDoc(doc(partner, "knowledge_sources", "src-noscope")))
  })

  it("treats active:false membership as non-member", async () => {
    const db = env.authenticatedContext("inactive", claims("firm-a", "associate", "confidential")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_sources", "src-matter")))
    await assertFails(getDoc(doc(db, "knowledge_chunks", "src-matter_0000")))
  })

  it("denies associate and clerk SDK reads after a live draft upgrade without reindex (MED-R3-1)", async () => {
    for (const [uid, role] of [
      ["associate", "associate"],
      ["clerk", "clerk"],
    ] as const) {
      const db = env.authenticatedContext(uid, claims("firm-a", role, "confidential")).firestore()
      await assertFails(getDoc(doc(db, "knowledge_sources", "src-draft-upgraded")))
      await assertFails(getDoc(doc(db, "knowledge_chunks", "src-draft-upgraded_0000")))
    }
  })

  it("denies SDK reads when the live draft is missing, unlabelled, cross-firm, or has no draftId", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    for (const id of ["src-draft-missing", "src-draft-unlabelled", "src-draft-xfirm", "src-draft-nodraftid"]) {
      await assertFails(getDoc(doc(associate, "knowledge_sources", id)))
      await assertFails(getDoc(doc(associate, "knowledge_chunks", `${id}_0000`)))
    }
  })

  it("denies a broad knowledge_sources list that does not constrain kind (MED-R4-1)", async () => {
    for (const [uid, role] of [
      ["associate", "associate"],
      ["clerk", "clerk"],
    ] as const) {
      const db = env.authenticatedContext(uid, claims("firm-a", role, "confidential")).firestore()
      await assertFails(getDocs(query(collection(db, "knowledge_sources"), where("firmId", "==", "firm-a"))))
      await assertFails(getDocs(query(collection(db, "knowledge_chunks"), where("firmId", "==", "firm-a"))))
    }
  })

  it("allows a kind-constrained non-draft list and denies a draft-kind list for uncleared users (MED-R4-1)", async () => {
    for (const [uid, role] of [
      ["associate", "associate"],
      ["clerk", "clerk"],
    ] as const) {
      const db = env.authenticatedContext(uid, claims("firm-a", role, "confidential")).firestore()
      const allowed = await assertSucceeds(
        getDocs(
          query(
            collection(db, "knowledge_sources"),
            where("firmId", "==", "firm-a"),
            where("kind", "in", ["paste", "docx"]),
            where("scope", "==", "firm"),
            where("matterId", "==", null),
            where("classification", "==", "internal")
          )
        )
      )
      const ids = allowed.docs.map((row) => row.id)
      expect(ids).toContain("src-firm")
      expect(ids).not.toContain("src-draft-upgraded")
      expect(ids).not.toContain("src-draft-missing")
      expect(ids).not.toContain("src-draft-unlabelled")
      expect(ids).not.toContain("src-draft-xfirm")
      await assertFails(
        getDocs(
          query(collection(db, "knowledge_sources"), where("firmId", "==", "firm-a"), where("kind", "==", "draft"))
        )
      )
    }
  })

  it("denies SDK reads when kind is absent, empty, or unknown (LOW-R4-1)", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    for (const id of ["src-nokind", "src-emptykind", "src-badkind"]) {
      await assertFails(getDoc(doc(associate, "knowledge_sources", id)))
      await assertFails(getDoc(doc(associate, "knowledge_chunks", `${id}_0000`)))
    }
  })

  it("lets cleared users SDK-read a draft-kind source and chunk", async () => {
    const associate = env.authenticatedContext("associate", claims("firm-a", "associate", "confidential")).firestore()
    await assertSucceeds(getDoc(doc(associate, "knowledge_sources", "src-draft-ok")))
    await assertSucceeds(getDoc(doc(associate, "knowledge_chunks", "src-draft-ok_0000")))
    const clerk = env.authenticatedContext("clerk", claims("firm-a", "clerk", "confidential")).firestore()
    await assertSucceeds(getDoc(doc(clerk, "knowledge_sources", "src-draft-ok")))
    await assertSucceeds(getDoc(doc(clerk, "knowledge_chunks", "src-draft-ok_0000")))
    const partner = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertSucceeds(getDoc(doc(partner, "knowledge_sources", "src-draft-upgraded")))
    await assertSucceeds(getDoc(doc(partner, "knowledge_chunks", "src-draft-upgraded_0000")))
  })

  it("term index is server-only and client writes are denied", async () => {
    const db = env.authenticatedContext("partner", claims("firm-a", "partner", "privileged-restricted")).firestore()
    await assertFails(getDoc(doc(db, "knowledge_terms", "term-bail")))
    await assertFails(setDoc(doc(db, "knowledge_sources", "src-new"), { firmId: "firm-a", classification: "internal" }))
    await assertFails(setDoc(doc(db, "knowledge_chunks", "src-new_0000"), { firmId: "firm-a", classification: "internal" }))
    expect(true).toBe(true)
  })
})
