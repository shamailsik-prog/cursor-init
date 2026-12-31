/**
 * Module 20: tenant isolation, clearance, matter membership, server-only writes.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("compendium rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-compendium",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "intern"), { firmId: "firm-a", role: "intern", clearanceLevel: "internal", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "peer"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matters", "matter-2"), { firmId: "firm-a", classification: "confidential", title: "M2" })
      await setDoc(doc(db, "matter_members", "matter-1_partner"), { firmId: "firm-a", matterId: "matter-1", userId: "partner" })
      await setDoc(doc(db, "matter_members", "matter-1_associate"), { firmId: "firm-a", matterId: "matter-1", userId: "associate" })
      await setDoc(doc(db, "matter_members", "matter-2_partner"), { firmId: "firm-a", matterId: "matter-2", userId: "partner" })
      await setDoc(doc(db, "compendiums", "cmp-internal"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-1",
        classification: "confidential",
      })
      await setDoc(doc(db, "compendiums", "cmp-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-2",
        classification: "privileged",
      })
      await setDoc(doc(db, "compendium_versions", "cmp-internal_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-internal",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      const mkAuthorities = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          order: i + 1,
          citation: `2099 SCMR ${4400 + i}`,
          locator: `2099 SCMR ${4400 + i}`,
          corpusId: `11111111-1111-4111-8111-${String(i + 1).padStart(12, "0")}`,
          classification: "confidential",
          treatment: "OK",
          extract: "Synthetic extract.",
        }))
      await setDoc(doc(db, "compendiums", "cmp-many-12"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-12",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(12),
      })
      await setDoc(doc(db, "compendiums", "cmp-many-30"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-30",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(30),
      })
      await setDoc(doc(db, "compendium_versions", "cmp-many-12_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-many-12",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendiums", "cmp-max-priv"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-max",
        classification: "confidential",
        maxCitationClassification: "privileged",
        authorities: mkAuthorities(12),
      })
      await setDoc(doc(db, "compendiums", "cmp-upgraded"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-up",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendium_versions", "cmp-upgraded_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-upgraded",
        matterId: "matter-1",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendiums", "cmp-legacy"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-legacy",
        classification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendium_versions", "cmp-legacy_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-legacy",
        matterId: "matter-1",
        classification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendiums", "cmp-xfirm-parent"), {
        firmId: "firm-b",
        matterId: "matter-b",
        noteId: "note-b",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendium_versions", "cmp-xfirm_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-xfirm-parent",
        matterId: "matter-1",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendiums", "cmp-xmatter"), {
        firmId: "firm-a",
        matterId: "matter-2",
        noteId: "note-x",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendium_versions", "cmp-xmatter_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-xmatter",
        matterId: "matter-1",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendium_versions", "cmp-missing-parent_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-does-not-exist",
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "compendiums", "cmp-max-only"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-max-only",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendium_versions", "cmp-max-only_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-max-only",
        matterId: "matter-1",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendiums", "cmp-missing-max-only"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-missing-max",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
      await setDoc(doc(db, "compendium_versions", "cmp-missing-max-only_1"), {
        firmId: "firm-a",
        compendiumId: "cmp-missing-max-only",
        matterId: "matter-1",
        classification: "confidential",
        maxCitationClassification: "confidential",
        authorities: mkAuthorities(1),
      })
    })
  })

  afterAll(async () => {
    await env?.cleanup()
  })

  function db(uid: string, claims: Record<string, string>) {
    return env.authenticatedContext(uid, claims).firestore()
  }

  it("partner member reads a cleared row; outsider, other firm, and under-clearance fail", async () => {
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    const other = db("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted" })
    const intern = db("intern", { firmId: "firm-a", role: "intern", clearanceLevel: "internal" })
    const peer = db("peer", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    await assertSucceeds(getDoc(doc(partner, "compendiums", "cmp-internal")))
    await assertSucceeds(getDoc(doc(associate, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(associate, "compendiums", "cmp-priv")))
    await assertFails(getDoc(doc(other, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(intern, "compendiums", "cmp-internal")))
    await assertFails(getDoc(doc(peer, "compendiums", "cmp-internal")))
    await assertSucceeds(getDoc(doc(partner, "compendium_versions", "cmp-internal_1")))
    await assertFails(
      setDoc(doc(partner, "compendiums", "cmp-new"), { firmId: "firm-a", matterId: "matter-1", classification: "confidential" })
    )
  })

  it("allows a cleared reader to get a 12+ authority row via stored maxCitationClassification", async () => {
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await assertSucceeds(getDoc(doc(partner, "compendiums", "cmp-many-12")))
    await assertSucceeds(getDoc(doc(associate, "compendiums", "cmp-many-12")))
    await assertSucceeds(getDoc(doc(partner, "compendiums", "cmp-many-30")))
    await assertSucceeds(getDoc(doc(associate, "compendiums", "cmp-many-30")))
    await assertSucceeds(getDoc(doc(partner, "compendium_versions", "cmp-many-12_1")))
    await expect(getDoc(doc(associate, "compendiums", "cmp-max-priv"))).rejects.toThrow()
    await assertSucceeds(getDoc(doc(partner, "compendiums", "cmp-max-priv")))
  })

  it("denies a version whose parent max was upgraded above the caller's clearance", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await assertSucceeds(getDoc(doc(associate, "compendium_versions", "cmp-max-only_1")))
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "compendiums", "cmp-max-only"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-max-only",
        classification: "confidential",
        maxCitationClassification: "privileged",
        authorities: [
          {
            order: 1,
            citation: "2099 SCMR 4400",
            locator: "2099 SCMR 4400",
            corpusId: "11111111-1111-4111-8111-000000000001",
            classification: "confidential",
            treatment: "OK",
            extract: "Synthetic extract.",
          },
        ],
      })
    })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-max-only_1"))).rejects.toThrow()
  })

  it("denies a version whose parent max was stripped while authorities exist", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await assertSucceeds(getDoc(doc(associate, "compendium_versions", "cmp-missing-max-only_1")))
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "compendiums", "cmp-missing-max-only"), {
        firmId: "firm-a",
        matterId: "matter-1",
        noteId: "note-missing-max",
        classification: "confidential",
        authorities: [
          {
            order: 1,
            citation: "2099 SCMR 4400",
            locator: "2099 SCMR 4400",
            corpusId: "11111111-1111-4111-8111-000000000001",
            classification: "confidential",
            treatment: "OK",
            extract: "Synthetic extract.",
          },
        ],
      })
    })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-missing-max-only_1"))).rejects.toThrow()
  })

  it("denies a version whose parent was upgraded above the caller's clearance", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await assertSucceeds(getDoc(doc(associate, "compendium_versions", "cmp-upgraded_1")))
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), "compendiums", "cmp-upgraded"),
        {
          firmId: "firm-a",
          matterId: "matter-1",
          noteId: "note-up",
          classification: "privileged",
          maxCitationClassification: "confidential",
          authorities: [],
        }
      )
    })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-upgraded_1"))).rejects.toThrow()
  })

  it("denies a legacy unlabelled parent and version when authorities exist", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(getDoc(doc(associate, "compendiums", "cmp-legacy"))).rejects.toThrow()
    await expect(getDoc(doc(partner, "compendiums", "cmp-legacy"))).rejects.toThrow()
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-legacy_1"))).rejects.toThrow()
    await expect(getDoc(doc(partner, "compendium_versions", "cmp-legacy_1"))).rejects.toThrow()
  })

  it("denies a cross-firm version even when the version row is labelled for the caller firm", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-xfirm_1"))).rejects.toThrow()
  })

  it("denies a cross-matter version whose parent is on a matter the caller is not a member of", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-xmatter_1"))).rejects.toThrow()
  })

  it("denies a version whose parent is missing", async () => {
    const associate = db("associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" })
    const partner = db("partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" })
    await expect(getDoc(doc(associate, "compendium_versions", "cmp-missing-parent_1"))).rejects.toThrow()
    await expect(getDoc(doc(partner, "compendium_versions", "cmp-missing-parent_1"))).rejects.toThrow()
  })
})
