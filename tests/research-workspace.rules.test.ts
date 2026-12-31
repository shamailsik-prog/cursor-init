/**
 * Module 18 research: tenant isolation, clearance, matter scope, and version parity.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, it } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"

const RULES = readFileSync(resolve(__dirname, "../firestore.rules"), "utf8")

describe("research note rules", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-research-notes",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "author"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "cleared-partner"), { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted", active: true })
      await setDoc(doc(db, "users", "matter-member"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_matter-member"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "matter-member",
      })
      await setDoc(doc(db, "research_notes", "note-a"), {
        firmId: "firm-a",
        proposition: "Bail test",
        classification: "confidential",
        createdBy: "author",
        matterIds: [],
      })
      await setDoc(doc(db, "research_notes", "note-legacy-citation"), {
        firmId: "firm-a",
        proposition: "Confidential label with privileged citation row",
        classification: "confidential",
        maxCitationClassification: "privileged",
        createdBy: "author",
        matterIds: [],
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: "11111111-1111-4111-8111-111111111111",
            citation: "2099 SCMR 4402",
            locator: "2099 SCMR 4402",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
            classification: "privileged",
          },
        ],
      })
      await setDoc(doc(db, "research_notes", "note-legacy-unlabelled"), {
        firmId: "firm-a",
        proposition: "Legacy citations without maxCitationClassification",
        classification: "confidential",
        createdBy: "author",
        matterIds: [],
        citationsInForce: [
          {
            citationNo: 1,
            corpusId: "11111111-1111-4111-8111-111111111111",
            citation: "2099 SCMR 4401",
            locator: "2099 SCMR 4401",
            score: 1,
            treatment: "OK",
            treatmentAlert: false,
          },
        ],
      })
      await setDoc(doc(db, "research_notes", "note-priv"), {
        firmId: "firm-a",
        proposition: "Privileged bail",
        classification: "privileged",
        createdBy: "author",
        matterIds: [],
      })
      await setDoc(doc(db, "research_notes", "note-matter"), {
        firmId: "firm-a",
        proposition: "Matter scoped",
        classification: "confidential",
        createdBy: "cleared-partner",
        matterIds: ["matter-1"],
      })
      await setDoc(doc(db, "research_note_versions", "note-matter_1"), {
        firmId: "firm-a",
        noteId: "note-matter",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      const mkConfidentialRows = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          citationNo: i + 1,
          corpusId: `11111111-1111-4111-8111-${String(i + 1).padStart(12, "0")}`,
          citation: `2099 SCMR ${4400 + i}`,
          locator: `2099 SCMR ${4400 + i}`,
          score: 1,
          treatment: "OK",
          treatmentAlert: false,
          classification: "confidential",
        }))
      await setDoc(doc(db, "research_notes", "note-many-12"), {
        firmId: "firm-a",
        proposition: "Twelve confidential citations",
        classification: "confidential",
        maxCitationClassification: "confidential",
        createdBy: "author",
        matterIds: [],
        citationsInForce: mkConfidentialRows(12),
      })
      await setDoc(doc(db, "research_notes", "note-many-30"), {
        firmId: "firm-a",
        proposition: "Thirty confidential citations",
        classification: "confidential",
        maxCitationClassification: "confidential",
        createdBy: "author",
        matterIds: [],
        citationsInForce: mkConfidentialRows(30),
      })
      await setDoc(doc(db, "research_note_versions", "note-many-12_1"), {
        firmId: "firm-a",
        noteId: "note-many-12",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "research_note_versions", "note-many-30_1"), {
        firmId: "firm-a",
        noteId: "note-many-30",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
      })
      await setDoc(doc(db, "research_sessions", "sess-owner"), {
        firmId: "firm-a",
        classification: "confidential",
        createdBy: "author",
        matterId: null,
      })
      await setDoc(doc(db, "research_sessions", "sess-other"), {
        firmId: "firm-a",
        classification: "confidential",
        createdBy: "cleared-partner",
        matterId: null,
      })
      await setDoc(doc(db, "research_subscriptions", "sub-owner"), {
        firmId: "firm-a",
        classification: "confidential",
        createdBy: "author",
        matterId: null,
        topic: "bail",
      })
      await setDoc(doc(db, "users", "peer-associate"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "public-clerk"), { firmId: "firm-a", role: "clerk", clearanceLevel: "public", active: true })
      await setDoc(doc(db, "research_subscriptions", "sub-matter"), {
        firmId: "firm-a",
        classification: "confidential",
        createdBy: "cleared-partner",
        matterId: "matter-1",
        topic: "matter bail",
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("allows the author in-firm and denies cross-firm reads", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    const other = env.authenticatedContext("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertSucceeds(getDoc(doc(author, "research_notes", "note-a")))
    await assertFails(getDoc(doc(other, "research_notes", "note-a")))
  })

  it("fails closed on legacy notes with citation rows but no maxCitationClassification", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(author, "research_notes", "note-legacy-unlabelled")))
  })

  it("allows cleared partners to read notes with many same-clearance citations via maxCitationClassification", async () => {
    const partner = env.authenticatedContext("cleared-partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertSucceeds(getDoc(doc(partner, "research_notes", "note-many-12")))
    await assertSucceeds(getDoc(doc(partner, "research_notes", "note-many-30")))
    await assertSucceeds(getDoc(doc(partner, "research_note_versions", "note-many-12_1")))
    await assertSucceeds(getDoc(doc(partner, "research_note_versions", "note-many-30_1")))
    await assertFails(getDoc(doc(author, "research_notes", "note-legacy-citation")))
    const undercleared = env.authenticatedContext("public-clerk", { firmId: "firm-a", role: "clerk", clearanceLevel: "public" }).firestore()
    await assertFails(getDoc(doc(undercleared, "research_notes", "note-many-12")))
    await assertFails(getDoc(doc(undercleared, "research_notes", "note-many-30")))
    await assertFails(getDoc(doc(undercleared, "research_note_versions", "note-many-12_1")))
    await assertFails(getDoc(doc(undercleared, "research_note_versions", "note-many-30_1")))
  })

  it("denies direct reads when a citation row exceeds caller clearance (legacy drift)", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(author, "research_notes", "note-legacy-citation")))
    const partner = env.authenticatedContext("cleared-partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertSucceeds(getDoc(doc(partner, "research_notes", "note-legacy-citation")))
  })

  it("denies associates cleared only to confidential when the note is privileged", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(author, "research_notes", "note-priv")))
    const partner = env.authenticatedContext("cleared-partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertSucceeds(getDoc(doc(partner, "research_notes", "note-priv")))
  })

  it("allows matter members and denies non-members for matter-scoped notes and versions", async () => {
    const member = env.authenticatedContext("matter-member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertSucceeds(getDoc(doc(member, "research_notes", "note-matter")))
    await assertSucceeds(getDoc(doc(member, "research_note_versions", "note-matter_1")))
    await assertFails(getDoc(doc(author, "research_notes", "note-matter")))
    await assertFails(getDoc(doc(author, "research_note_versions", "note-matter_1")))
  })

  it("scopes no-matter sessions and subscriptions to the owner", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    const partner = env.authenticatedContext("cleared-partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertSucceeds(getDoc(doc(author, "research_sessions", "sess-owner")))
    await assertSucceeds(getDoc(doc(author, "research_subscriptions", "sub-owner")))
    await assertFails(getDoc(doc(partner, "research_sessions", "sess-owner")))
    await assertFails(getDoc(doc(author, "research_sessions", "sess-other")))
  })

  it("mutant 6 guard: no-matter notes are owner-scoped for non-partners", async () => {
    const peer = env.authenticatedContext("peer-associate", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(peer, "research_notes", "note-a")))
  })

  it("mutant 7 guard: no-matter subscriptions are not firm-wide", async () => {
    const partner = env.authenticatedContext("cleared-partner", { firmId: "firm-a", role: "partner", clearanceLevel: "privileged-restricted" }).firestore()
    await assertFails(getDoc(doc(partner, "research_subscriptions", "sub-owner")))
  })

  it("mutant 8 guard: matter-scoped subscriptions require matter membership", async () => {
    const author = env.authenticatedContext("author", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(author, "research_subscriptions", "sub-matter")))
    const member = env.authenticatedContext("matter-member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertSucceeds(getDoc(doc(member, "research_subscriptions", "sub-matter")))
  })
})

describe("argument set rules (Module 19)", () => {
  let env: RulesTestEnvironment

  beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":")
    env = await initializeTestEnvironment({
      projectId: "demo-argument-sets",
      firestore: { rules: RULES, host, port: Number(port) },
    })
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "firms", "firm-a"), { firmId: "firm-a", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "firms", "firm-b"), { firmId: "firm-b", mfaEnforcedRoles: [] })
      await setDoc(doc(db, "users", "member"), { firmId: "firm-a", role: "associate", clearanceLevel: "confidential", active: true })
      await setDoc(doc(db, "users", "other"), { firmId: "firm-b", role: "partner", clearanceLevel: "privileged", active: true })
      await setDoc(doc(db, "matters", "matter-1"), { firmId: "firm-a", classification: "confidential", title: "M1" })
      await setDoc(doc(db, "matter_members", "matter-1_member"), {
        firmId: "firm-a",
        matterId: "matter-1",
        userId: "member",
      })
      await setDoc(doc(db, "argument_sets", "set-a"), {
        firmId: "firm-a",
        noteId: "note-a",
        matterIds: ["matter-1"],
        classification: "confidential",
        maxCitationClassification: "confidential",
        createdBy: "member",
        proposition: "Bail",
        points: [],
      })
      await setDoc(doc(db, "argument_set_versions", "set-a_1"), {
        firmId: "firm-a",
        setId: "set-a",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
        author: "member",
        changedFields: ["points"],
        proposition: "Bail",
        points: [],
      })
    })
  })

  afterAll(async () => {
    await env.cleanup()
  })

  it("allows matter members and denies other firms", async () => {
    const member = env.authenticatedContext("member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    const other = env.authenticatedContext("other", { firmId: "firm-b", role: "partner", clearanceLevel: "privileged" }).firestore()
    await assertSucceeds(getDoc(doc(member, "argument_sets", "set-a")))
    await assertSucceeds(getDoc(doc(member, "argument_set_versions", "set-a_1")))
    await assertFails(getDoc(doc(other, "argument_sets", "set-a")))
  })

  it("mutant argument-class guard: missing classification denies read", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "argument_sets", "set-nolabel"), {
        firmId: "firm-a",
        noteId: "note-a",
        matterIds: ["matter-1"],
        maxCitationClassification: "confidential",
        createdBy: "member",
        proposition: "Bail",
        points: [],
      })
    })
    const member = env.authenticatedContext("member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(member, "argument_sets", "set-nolabel")))
  })

  it("mutant R19-M30 guard: confidential version denied when parent argument_set is privileged", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "argument_sets", "set-priv-parent"), {
        firmId: "firm-a",
        noteId: "note-a",
        matterIds: ["matter-1"],
        classification: "privileged",
        maxCitationClassification: "privileged",
        createdBy: "member",
        proposition: "Bail",
        points: [],
      })
      await setDoc(doc(db, "argument_set_versions", "set-priv-parent_1"), {
        firmId: "firm-a",
        setId: "set-priv-parent",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
        author: "member",
        changedFields: ["points"],
        proposition: "Bail",
        points: [],
      })
    })
    const member = env.authenticatedContext("member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(member, "argument_set_versions", "set-priv-parent_1")))
  })

  it("mutant R19-M30 guard: version read denied when parent argument_set is missing", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "argument_set_versions", "orphan_1"), {
        firmId: "firm-a",
        setId: "missing-set-parent",
        version: 1,
        classification: "confidential",
        maxCitationClassification: "confidential",
        author: "member",
        changedFields: ["points"],
        proposition: "Bail",
        points: [],
      })
    })
    const member = env.authenticatedContext("member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(member, "argument_set_versions", "orphan_1")))
  })

  it("mutant argument-max guard: confidential reader denied when maxCitationClassification is privileged", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, "argument_sets", "set-priv"), {
        firmId: "firm-a",
        noteId: "note-a",
        matterIds: ["matter-1"],
        classification: "confidential",
        maxCitationClassification: "privileged",
        createdBy: "member",
        proposition: "Bail",
        points: [],
      })
    })
    const member = env.authenticatedContext("member", { firmId: "firm-a", role: "associate", clearanceLevel: "confidential" }).firestore()
    await assertFails(getDoc(doc(member, "argument_sets", "set-priv")))
  })
})