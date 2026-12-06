/**
 * AUTH-001b. List queries must not return a row get denies (L1-17). A matter-keyed
 * read follows the matter's current label (L1-18). An intern does not read documents
 * or document version metadata (F-D2-01, F319-L-02). A legacy committee output follows
 * each document's label and that document's matter (F319-M-01). An explicit jobs.engine
 * null stays denied (F319-L-03). A notification follows its matter's current label
 * (F319-L-04). A workflow activity list reads matterId directly (F319-L1-01). A legacy
 * output over two matters stays within the access-call budget (L1-04). A row labelled above its matter stays unreadable (Q03-05, Q10, Q14,
 * Q16, Q17, Q19, Q20). A proposition label equals its matter's label (Q26).
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where, type QueryConstraint } from "firebase/firestore"

const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const
for (const name of PROVIDER_KEYS) delete process.env[name]

const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "auth001b"
const MATTER_IN = "b-in"
const MATTER_PRIV = "b-priv"
const MATTER_TOMB = "b-tomb"
const MATTER_LIFT = "b-lift"
const MATTER_ABOVE = "b-above"
const MATTER_M01 = "b-m01"
const MATTER_RAISE = "b-raise"
const MATTER_NOTE = "b-note"
const MATTER_ONE = "b-one"
const MATTER_TWO = "b-two"
const MATTER_LOCK = "b-lock"
const INTERNAL = "internal"
const PRIVILEGED = "privileged"
const PR = "privileged-restricted"
const CONFIDENTIAL = "confidential"

type Actor = { uid: string; role: string; clearanceLevel: string }

const ACTORS = {
  clerk: { uid: "b-clerk", role: "clerk", clearanceLevel: PR },
  partner: { uid: "b-partner", role: "partner", clearanceLevel: PR },
  partnerLow: { uid: "b-partner-low", role: "partner", clearanceLevel: INTERNAL },
  assoc: { uid: "b-assoc", role: "associate", clearanceLevel: INTERNAL },
  assocTop: { uid: "b-assoc-top", role: "associate", clearanceLevel: PR },
  intern: { uid: "b-intern", role: "intern", clearanceLevel: PR },
  accounts: { uid: "b-accounts", role: "accounts", clearanceLevel: INTERNAL },
} as const

type ActorKey = keyof typeof ACTORS

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-e2e-auth-001b",
    firestore: { rules: RULES },
  })
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    const matter = (id: string, classification: string) =>
      setDoc(doc(db, "matters", id), { firmId: FIRM, title: id, classification, clientId: "c" })
    await matter(MATTER_IN, INTERNAL)
    await matter(MATTER_PRIV, PRIVILEGED)
    await matter(MATTER_TOMB, INTERNAL)
    await matter(MATTER_LIFT, INTERNAL)
    await matter(MATTER_ABOVE, INTERNAL)
    await matter(MATTER_M01, INTERNAL)
    await matter(MATTER_RAISE, INTERNAL)
    await matter(MATTER_NOTE, INTERNAL)
    await matter(MATTER_ONE, INTERNAL)
    await matter(MATTER_TWO, INTERNAL)
    await matter(MATTER_LOCK, PR)
    await setDoc(doc(db, "matter_tombstones", MATTER_TOMB), { firmId: FIRM, matterId: MATTER_TOMB })
    for (const actor of Object.values(ACTORS)) {
      await setDoc(doc(db, "users", actor.uid), {
        active: true,
        firmId: FIRM,
        role: actor.role,
        clearanceLevel: actor.clearanceLevel,
      })
    }
    const member = (matterId: string, uid: string, classification = INTERNAL) =>
      setDoc(doc(db, "matter_members", `${matterId}_${uid}`), { firmId: FIRM, matterId, userId: uid, classification })
    await member(MATTER_IN, ACTORS.clerk.uid)
    await member(MATTER_IN, ACTORS.partner.uid)
    await member(MATTER_IN, ACTORS.assoc.uid)
    await member(MATTER_IN, ACTORS.assocTop.uid)
    await member(MATTER_IN, ACTORS.intern.uid)
    await member(MATTER_PRIV, ACTORS.partner.uid, PRIVILEGED)
    await member(MATTER_LIFT, ACTORS.assoc.uid)
    await member(MATTER_LIFT, ACTORS.assocTop.uid)
    await member(MATTER_ABOVE, ACTORS.assoc.uid)
    await member(MATTER_ABOVE, ACTORS.assocTop.uid)
    await member(MATTER_ABOVE, ACTORS.accounts.uid)
    await member(MATTER_M01, ACTORS.assoc.uid)
    await member(MATTER_M01, ACTORS.assocTop.uid)
    await member(MATTER_RAISE, ACTORS.assoc.uid)
    await member(MATTER_RAISE, ACTORS.assocTop.uid)
    await member(MATTER_NOTE, ACTORS.assoc.uid)
    await member(MATTER_NOTE, ACTORS.assocTop.uid)
    await member(MATTER_ONE, ACTORS.assoc.uid)
    await member(MATTER_ONE, ACTORS.assocTop.uid)
    await member(MATTER_ONE, ACTORS.partner.uid, PR)
    await member(MATTER_TWO, ACTORS.assoc.uid)
    await member(MATTER_TWO, ACTORS.assocTop.uid)
    await member(MATTER_TWO, ACTORS.partner.uid, PR)
    await member(MATTER_LOCK, ACTORS.partner.uid, PR)
    await member(MATTER_TOMB, ACTORS.assoc.uid)
    await member(MATTER_PRIV, ACTORS.assoc.uid)

    const docRow = (id: string, matterId: string | null, classification: string) =>
      setDoc(doc(db, "documents", id), { firmId: FIRM, matterId, classification })
    await docRow("doc-loose", null, CONFIDENTIAL)
    await docRow("doc-priv", MATTER_PRIV, INTERNAL)
    await docRow("doc-tomb", MATTER_TOMB, INTERNAL)
    await docRow("doc-in", MATTER_IN, INTERNAL)
    await docRow("doc-m01-a", MATTER_M01, INTERNAL)
    await docRow("doc-m01-b", MATTER_M01, INTERNAL)
    await docRow("doc-m01-pr", MATTER_M01, PR)
    await docRow("doc-m01-lift", MATTER_RAISE, INTERNAL)
    await docRow("doc-two-a", MATTER_ONE, INTERNAL)
    await docRow("doc-two-b", MATTER_TWO, INTERNAL)
    await docRow("doc-two-pr", MATTER_TWO, PR)
    await docRow("doc-act", MATTER_ONE, INTERNAL)

    await setDoc(doc(db, "committee_outputs", "co-ok"), {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: [],
    })
    await setDoc(doc(db, "committee_outputs", "co-priv"), {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-priv"],
    })
    await setDoc(doc(db, "committee_outputs", "co-tomb"), {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-tomb"],
    })
    const legacy = (id: string, documentIds: string[]) =>
      setDoc(doc(db, "committee_outputs", id), {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds,
      })
    await legacy("co-m01-one", ["doc-m01-a"])
    await legacy("co-m01-pr", ["doc-m01-pr"])
    await legacy("co-m01-both", ["doc-m01-a", "doc-m01-b"])
    await legacy("co-m01-mixed", ["doc-m01-a", "doc-m01-pr"])
    await legacy("co-m01-mixed-rev", ["doc-m01-pr", "doc-m01-a"])
    await legacy("co-m01-lift", ["doc-m01-lift"])
    await legacy("co-two", ["doc-two-a", "doc-two-b"])
    await legacy("co-two-pr", ["doc-two-a", "doc-two-pr"])
    await legacy("co-two-tomb", ["doc-two-a", "doc-tomb"])

    const activity = (id: string, matterId: string | null) =>
      setDoc(doc(db, "workflow_ops_activity", id), {
        firmId: FIRM,
        matterId,
        documentId: "doc-act",
        classification: INTERNAL,
      })
    await activity("act-safe", MATTER_ONE)
    await activity("act-priv", MATTER_PRIV)
    await activity("act-tomb", MATTER_TOMB)
    await activity("act-lock", MATTER_LOCK)
    await activity("act-null", null)

    const job = (id: string, extra: Record<string, unknown>) =>
      setDoc(doc(db, "jobs", id), { firmId: FIRM, classification: CONFIDENTIAL, matterId: null, documentId: "doc-loose", ...extra })
    await job("job-ok", {})
    await job("job-null", { engine: null })
    await job("job-priv", { documentId: "doc-priv" })
    await job("job-tomb", { documentId: "doc-tomb" })
    await job("job-engine", { engine: "p2" })
    await setDoc(doc(db, "jobs", "job-absent"), {
      firmId: FIRM,
      classification: CONFIDENTIAL,
      matterId: null,
      documentId: "doc-loose",
    })
    await setDoc(doc(db, "jobs", "job-bound"), {
      firmId: FIRM,
      classification: INTERNAL,
      matterId: MATTER_IN,
      documentId: "doc-in",
    })
    await setDoc(doc(db, "jobs", "job-live"), {
      firmId: FIRM,
      classification: INTERNAL,
      matterId: MATTER_IN,
      documentId: "doc-in",
    })

    const version = (id: string, documentId: string, matterId: string | null, classification: string) =>
      setDoc(doc(db, "document_versions", id), { firmId: FIRM, documentId, matterId, classification })
    await version("ver-ok", "doc-loose", null, CONFIDENTIAL)
    await version("ver-priv", "doc-priv", null, CONFIDENTIAL)
    await version("ver-tomb", "doc-tomb", null, CONFIDENTIAL)
    await version("ver-bound", "doc-in", MATTER_IN, INTERNAL)

    const lift = { firmId: FIRM, matterId: MATTER_LIFT, classification: INTERNAL }
    for (const name of [
      "matter_parties",
      "matter_events",
      "evidence_items",
      "custody_events",
      "committee_outputs",
      "matter_report_export_analytics",
      "filing_packet_artifacts",
      "workflow_ops_alert_digests",
    ]) {
      await setDoc(doc(db, name, `lift-${name}`), lift)
    }
    await setDoc(doc(db, "matter_parties", "party-null"), { firmId: FIRM, matterId: null, classification: INTERNAL })
    await setDoc(doc(db, "matter_parties", "party-in"), { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })
    await setDoc(doc(db, "follow_ups", "fu-in"), { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })
    await setDoc(doc(db, "filing_packet_artifacts", "file-in"), { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })

    const above = { firmId: FIRM, matterId: MATTER_ABOVE, classification: PRIVILEGED }
    await setDoc(doc(db, "matter_members", "above-member"), { ...above, userId: "b-other" })
    await setDoc(doc(db, "follow_ups", "above-fu"), above)
    await setDoc(doc(db, "intimation_register", "above-ir"), { ...above, status: "asked" })
    await setDoc(doc(db, "routing_queue", "above-rq"), above)
    await setDoc(doc(db, "propositions", "prop-high"), above)
    await setDoc(doc(db, "propositions", "prop-eq"), { firmId: FIRM, matterId: MATTER_ABOVE, classification: INTERNAL })
    await setDoc(doc(db, "notifications", "note-lift-assoc"), {
      firmId: FIRM,
      matterId: MATTER_NOTE,
      userId: ACTORS.assoc.uid,
      read: false,
    })
    await setDoc(doc(db, "notifications", "note-lift-top"), {
      firmId: FIRM,
      matterId: MATTER_NOTE,
      userId: ACTORS.assocTop.uid,
      read: false,
    })
    await setDoc(doc(db, "notifications", "note-in"), {
      firmId: FIRM,
      matterId: MATTER_IN,
      userId: ACTORS.assoc.uid,
      read: false,
    })
    await setDoc(doc(db, "notifications", "note-null"), {
      firmId: FIRM,
      matterId: null,
      userId: ACTORS.assoc.uid,
      read: false,
    })
  })
})

afterAll(async () => {
  await env?.cleanup()
})

async function client(key: ActorKey) {
  const actor: Actor = ACTORS[key]
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as {
    sign_in_provider: "password"
  }
  return env
    .authenticatedContext(actor.uid, {
      firmId: FIRM,
      role: actor.role,
      clearanceLevel: actor.clearanceLevel,
      firebase,
    })
    .firestore()
}

async function allowGet(key: ActorKey, collectionName: string, id: string) {
  await assertSucceeds(getDoc(doc(await client(key), collectionName, id)))
}

async function denyGet(key: ActorKey, collectionName: string, id: string) {
  await assertFails(getDoc(doc(await client(key), collectionName, id)))
}

async function listed(key: ActorKey, collectionName: string, filters: Record<string, unknown>): Promise<string[]> {
  const constraints: QueryConstraint[] = Object.entries(filters).map(([field, value]) => where(field, "==", value))
  const snap = await assertSucceeds(getDocs(query(collection(await client(key), collectionName), ...constraints)))
  return snap.docs.map((row) => row.id).sort()
}

async function denyList(key: ActorKey, collectionName: string, filters: Record<string, unknown>) {
  const constraints: QueryConstraint[] = Object.entries(filters).map(([field, value]) => where(field, "==", value))
  await assertFails(getDocs(query(collection(await client(key), collectionName), ...constraints)))
}

describe("L1-17 list matches get", () => {
  it("committee_outputs: a matterId null list cannot return a privileged or tombstoned document get denies", async () => {
    await allowGet("clerk", "committee_outputs", "co-ok")
    await denyGet("clerk", "committee_outputs", "co-priv")
    await denyGet("clerk", "committee_outputs", "co-tomb")
    await allowGet("partner", "committee_outputs", "co-priv")
    await denyGet("partner", "committee_outputs", "co-tomb")
    await denyList("clerk", "committee_outputs", { firmId: FIRM, matterId: null, classification: INTERNAL })
    expect(await listed("clerk", "committee_outputs", { firmId: FIRM, matterId: null, classification: INTERNAL, documentIds: [] })).toEqual([
      "co-ok",
    ])
    await denyList("clerk", "committee_outputs", {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-priv"],
    })
    await denyList("partner", "committee_outputs", {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-tomb"],
    })
    expect(
      await listed("partner", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-priv"],
      })
    ).toEqual(["co-priv"])
  })

  it("jobs: a matterId null list cannot return an engine row or a row whose document get denies", async () => {
    await allowGet("clerk", "jobs", "job-ok")
    await allowGet("clerk", "jobs", "job-absent")
    await denyGet("clerk", "jobs", "job-null")
    await denyGet("partner", "jobs", "job-null")
    await denyGet("clerk", "jobs", "job-priv")
    await denyGet("clerk", "jobs", "job-tomb")
    await denyGet("clerk", "jobs", "job-engine")
    await allowGet("partner", "jobs", "job-priv")
    await denyGet("partner", "jobs", "job-tomb")
    await denyGet("partner", "jobs", "job-engine")
    await denyList("clerk", "jobs", { firmId: FIRM, matterId: null, classification: CONFIDENTIAL })
    await denyList("clerk", "jobs", {
      firmId: FIRM,
      matterId: null,
      classification: CONFIDENTIAL,
      documentId: "doc-loose",
      engine: null,
    })
    await denyList("partner", "jobs", {
      firmId: FIRM,
      matterId: null,
      classification: CONFIDENTIAL,
      documentId: "doc-priv",
      engine: null,
    })
    await denyList("clerk", "jobs", {
      firmId: FIRM,
      matterId: null,
      classification: CONFIDENTIAL,
      documentId: "doc-loose",
      engine: "p2",
    })
    await allowGet("assoc", "jobs", "job-bound")
    await denyList("assoc", "jobs", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })
    await denyList("assoc", "jobs", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL, engine: null })
  })

  it("document_versions: a matterId null list cannot return a row whose document get denies", async () => {
    await allowGet("clerk", "document_versions", "ver-ok")
    await denyGet("clerk", "document_versions", "ver-priv")
    await denyGet("clerk", "document_versions", "ver-tomb")
    await allowGet("partner", "document_versions", "ver-priv")
    await denyGet("partner", "document_versions", "ver-tomb")
    await denyList("clerk", "document_versions", { firmId: FIRM, matterId: null, classification: CONFIDENTIAL })
    expect(
      await listed("clerk", "document_versions", {
        firmId: FIRM,
        matterId: null,
        classification: CONFIDENTIAL,
        documentId: "doc-loose",
      })
    ).toEqual(["ver-ok"])
    await denyList("clerk", "document_versions", {
      firmId: FIRM,
      matterId: null,
      classification: CONFIDENTIAL,
      documentId: "doc-priv",
    })
    expect(
      await listed("partner", "document_versions", {
        firmId: FIRM,
        matterId: null,
        classification: CONFIDENTIAL,
        documentId: "doc-priv",
      })
    ).toEqual(["ver-priv"])
  })
})

describe("L1-18 the matter's current label binds every matter-keyed read", () => {
  const sweep = [
    "matter_parties",
    "matter_events",
    "evidence_items",
    "custody_events",
    "committee_outputs",
    "matter_report_export_analytics",
    "filing_packet_artifacts",
    "workflow_ops_alert_digests",
  ]

  it("after a label raise an internal member and an internal partner lose the row; a cleared reader keeps it", async () => {
    await allowGet("assoc", "matter_parties", "lift-matter_parties")
    await allowGet("partnerLow", "matter_parties", "lift-matter_parties")
    await allowGet("partner", "matter_parties", "lift-matter_parties")
    expect(
      await listed("assoc", "matter_parties", { firmId: FIRM, matterId: MATTER_LIFT, classification: INTERNAL })
    ).toContain("lift-matter_parties")
    for (const name of sweep) await allowGet("assoc", name, `lift-${name}`)

    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "matters", MATTER_LIFT), { classification: PR })
    })
    try {
      for (const name of sweep) {
        await denyGet("assoc", name, `lift-${name}`)
        await denyList("assoc", name, { firmId: FIRM, matterId: MATTER_LIFT, classification: INTERNAL })
        await allowGet("assocTop", name, `lift-${name}`)
        expect(await listed("assocTop", name, { firmId: FIRM, matterId: MATTER_LIFT, classification: INTERNAL })).toContain(
          `lift-${name}`
        )
      }
      await denyGet("partnerLow", "matter_parties", "lift-matter_parties")
      await denyList("partnerLow", "matter_parties", { firmId: FIRM, matterId: MATTER_LIFT, classification: INTERNAL })
      await allowGet("partner", "matter_parties", "lift-matter_parties")
    } finally {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), "matters", MATTER_LIFT), { classification: INTERNAL })
      })
    }
  })

  it("a standalone matter_parties row stays partner-only", async () => {
    await allowGet("partner", "matter_parties", "party-null")
    await denyGet("assocTop", "matter_parties", "party-null")
  })
})

describe("F-D2-01 interns do not read documents", () => {
  it("an intern member is denied the document get and list a cleared associate still reads", async () => {
    await denyGet("intern", "documents", "doc-in")
    await denyList("intern", "documents", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })
    await allowGet("assoc", "documents", "doc-in")
    await allowGet("clerk", "documents", "doc-in")
    await allowGet("partner", "documents", "doc-in")
    expect(await listed("assoc", "documents", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })).toEqual(["doc-in"])
    await denyGet("intern", "document_versions", "ver-bound")
    await denyList("intern", "document_versions", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL })
    await allowGet("intern", "follow_ups", "fu-in")
  })
})

describe("F319-M-01 a legacy committee output follows each document", () => {
  it("get and list allow a single internal document and deny a privileged-restricted document", async () => {
    await allowGet("assoc", "committee_outputs", "co-m01-one")
    await denyGet("assoc", "committee_outputs", "co-m01-pr")
    await allowGet("assocTop", "committee_outputs", "co-m01-pr")
    expect(
      await listed("assoc", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-a"],
      })
    ).toEqual(["co-m01-one"])
    await denyList("assoc", "committee_outputs", {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-m01-pr"],
    })
    expect(
      await listed("assocTop", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-pr"],
      })
    ).toEqual(["co-m01-pr"])
  })

  it("get and list allow two cleared documents and deny a mix in either order", async () => {
    await allowGet("assoc", "committee_outputs", "co-m01-both")
    await denyGet("assoc", "committee_outputs", "co-m01-mixed")
    await denyGet("assoc", "committee_outputs", "co-m01-mixed-rev")
    await allowGet("assocTop", "committee_outputs", "co-m01-mixed")
    await allowGet("assocTop", "committee_outputs", "co-m01-mixed-rev")
    expect(
      await listed("assoc", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-a", "doc-m01-b"],
      })
    ).toEqual(["co-m01-both"])
    await denyList("assoc", "committee_outputs", {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-m01-a", "doc-m01-pr"],
    })
    await denyList("assoc", "committee_outputs", {
      firmId: FIRM,
      matterId: null,
      classification: INTERNAL,
      documentIds: ["doc-m01-pr", "doc-m01-a"],
    })
    expect(
      await listed("assocTop", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-a", "doc-m01-pr"],
      })
    ).toEqual(["co-m01-mixed"])
  })

  it("a raise of the document's matter after the output exists denies the internal member", async () => {
    await allowGet("assoc", "committee_outputs", "co-m01-lift")
    expect(
      await listed("assoc", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-lift"],
      })
    ).toEqual(["co-m01-lift"])
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "matters", MATTER_RAISE), { classification: PR })
    })
    try {
      await denyGet("assoc", "committee_outputs", "co-m01-lift")
      await denyList("assoc", "committee_outputs", {
        firmId: FIRM,
        matterId: null,
        classification: INTERNAL,
        documentIds: ["doc-m01-lift"],
      })
      await allowGet("assocTop", "committee_outputs", "co-m01-lift")
      expect(
        await listed("assocTop", "committee_outputs", {
          firmId: FIRM,
          matterId: null,
          classification: INTERNAL,
          documentIds: ["doc-m01-lift"],
        })
      ).toEqual(["co-m01-lift"])
    } finally {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), "matters", MATTER_RAISE), { classification: INTERNAL })
      })
    }
  })
})

describe("F319-L-02 interns do not read document version metadata", () => {
  it("an intern member is denied get and list; a cleared associate still reads both", async () => {
    await denyGet("intern", "document_versions", "ver-bound")
    await denyList("intern", "document_versions", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL, documentId: "doc-in" })
    await allowGet("assoc", "document_versions", "ver-bound")
    await allowGet("clerk", "document_versions", "ver-bound")
    await allowGet("partner", "document_versions", "ver-bound")
    expect(
      await listed("assoc", "document_versions", {
        firmId: FIRM,
        matterId: MATTER_IN,
        classification: INTERNAL,
        documentId: "doc-in",
      })
    ).toEqual(["ver-bound"])
  })
})

describe("F319-L-03 an explicit jobs engine null stays denied", () => {
  it("get allows a missing engine key and denies null and a named engine; list of either is denied", async () => {
    await allowGet("clerk", "jobs", "job-absent")
    await allowGet("assoc", "jobs", "job-live")
    await denyGet("clerk", "jobs", "job-null")
    await denyGet("assoc", "jobs", "job-null")
    await denyGet("partner", "jobs", "job-null")
    await denyGet("clerk", "jobs", "job-engine")
    await denyList("clerk", "jobs", { firmId: FIRM, classification: CONFIDENTIAL, matterId: null, documentId: "doc-loose", engine: null })
    await denyList("partner", "jobs", { firmId: FIRM, classification: CONFIDENTIAL, matterId: null, documentId: "doc-loose", engine: "p2" })
    await denyList("assoc", "jobs", { firmId: FIRM, classification: INTERNAL, matterId: MATTER_IN, documentId: "doc-in" })
  })
})

describe("F319-L-04 a notification follows the matter's current label", () => {
  async function markRead(key: ActorKey, id: string) {
    await assertSucceeds(updateDoc(doc(await client(key), "notifications", id), { read: true, readAt: 1 }))
  }

  async function denyMarkRead(key: ActorKey, id: string) {
    await assertFails(updateDoc(doc(await client(key), "notifications", id), { read: true, readAt: 1 }))
  }

  it("before a raise the owner reads and marks the row; a null matterId stays readable", async () => {
    await allowGet("assoc", "notifications", "note-lift-assoc")
    await markRead("assoc", "note-lift-assoc")
    expect(
      await listed("assoc", "notifications", { firmId: FIRM, userId: ACTORS.assoc.uid, matterId: MATTER_NOTE })
    ).toEqual(["note-lift-assoc"])
    await allowGet("assoc", "notifications", "note-null")
    expect(
      await listed("assoc", "notifications", { firmId: FIRM, userId: ACTORS.assoc.uid, matterId: null })
    ).toEqual(["note-null"])
    await allowGet("assoc", "notifications", "note-in")
  })

  it("after the matter is raised the owner is denied get, list and update; a cleared owner keeps the row", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "matters", MATTER_NOTE), { classification: PR })
    })
    try {
      await denyGet("assoc", "notifications", "note-lift-assoc")
      await denyList("assoc", "notifications", { firmId: FIRM, userId: ACTORS.assoc.uid, matterId: MATTER_NOTE })
      await denyMarkRead("assoc", "note-lift-assoc")
      await allowGet("assocTop", "notifications", "note-lift-top")
      expect(
        await listed("assocTop", "notifications", { firmId: FIRM, userId: ACTORS.assocTop.uid, matterId: MATTER_NOTE })
      ).toEqual(["note-lift-top"])
      await markRead("assocTop", "note-lift-top")
      await allowGet("assoc", "notifications", "note-in")
      await allowGet("assoc", "notifications", "note-null")
      expect(
        await listed("assoc", "notifications", { firmId: FIRM, userId: ACTORS.assoc.uid, matterId: MATTER_IN })
      ).toEqual(["note-in"])
    } finally {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), "matters", MATTER_NOTE), { classification: INTERNAL })
      })
    }
  })
})

describe("cleared staff keep the reads a live internal matter already allowed", () => {
  it("associate, clerk and partner still read the internal lattice sample", async () => {
    await allowGet("assoc", "documents", "doc-in")
    await allowGet("clerk", "documents", "doc-loose")
    await allowGet("partner", "jobs", "job-live")
    await allowGet("assoc", "document_versions", "ver-bound")
    await allowGet("assoc", "matter_parties", "party-in")
    await allowGet("assoc", "follow_ups", "fu-in")
    await allowGet("clerk", "filing_packet_artifacts", "file-in")
    await allowGet("partner", "filing_packet_artifacts", "file-in")
  })
})

describe("a row labelled above its matter stays unreadable", () => {
  const rows = [
    ["matter_members", "above-member"],
    ["follow_ups", "above-fu"],
    ["intimation_register", "above-ir"],
    ["routing_queue", "above-rq"],
  ] as const

  it.each(rows)("%s get and list deny a reader cleared for the matter but not the row", async (collectionName, id) => {
    await denyGet("assoc", collectionName, id)
    await denyList("assoc", collectionName, { firmId: FIRM, matterId: MATTER_ABOVE, classification: PRIVILEGED })
    await allowGet("assocTop", collectionName, id)
    expect(
      await listed("assocTop", collectionName, { firmId: FIRM, matterId: MATTER_ABOVE, classification: PRIVILEGED })
    ).toContain(id)
  })

  it("accounts cannot read an intimation row labelled above the matter", async () => {
    await denyGet("accounts", "intimation_register", "above-ir")
    await denyList("accounts", "intimation_register", { firmId: FIRM, matterId: MATTER_ABOVE, classification: PRIVILEGED })
  })
})

describe("Q26 a proposition label equals the matter label", () => {
  it("create above the matter is denied and create at the matter label is allowed", async () => {
    const db = await client("assocTop")
    await assertFails(
      setDoc(doc(db, "propositions", "prop-create-high"), {
        firmId: FIRM,
        matterId: MATTER_ABOVE,
        classification: PRIVILEGED,
      })
    )
    await assertSucceeds(
      setDoc(doc(db, "propositions", "prop-create-eq"), {
        firmId: FIRM,
        matterId: MATTER_ABOVE,
        classification: INTERNAL,
      })
    )
  })

  it("an update of a stored label that is not the matter label is denied", async () => {
    await assertFails(updateDoc(doc(await client("assocTop"), "propositions", "prop-high"), { supersededBy: "later" }))
    await assertSucceeds(updateDoc(doc(await client("assocTop"), "propositions", "prop-eq"), { supersededBy: "later" }))
    await denyGet("assoc", "propositions", "prop-high")
    await allowGet("assoc", "propositions", "prop-eq")
  })
})

describe("F319-L1-01 an activity list cannot return a row get denies", () => {
  const leak = { firmId: FIRM, documentId: "doc-act", classification: INTERNAL }

  it("a query that does not constrain matterId is denied, including privileged, tombstoned and restricted rows", async () => {
    await allowGet("assoc", "workflow_ops_activity", "act-safe")
    await denyGet("assoc", "workflow_ops_activity", "act-priv")
    await denyGet("assoc", "workflow_ops_activity", "act-tomb")
    await denyGet("assoc", "workflow_ops_activity", "act-lock")
    await allowGet("assoc", "workflow_ops_activity", "act-null")
    await denyList("assoc", "workflow_ops_activity", leak)
    expect(await listed("assoc", "workflow_ops_activity", { ...leak, matterId: MATTER_ONE })).toEqual(["act-safe"])
    expect(await listed("assoc", "workflow_ops_activity", { ...leak, matterId: null })).toEqual(["act-null"])
    await denyList("assoc", "workflow_ops_activity", { ...leak, matterId: MATTER_PRIV })
    await denyList("assoc", "workflow_ops_activity", { ...leak, matterId: MATTER_TOMB })
    await denyList("assoc", "workflow_ops_activity", { ...leak, matterId: MATTER_LOCK })
    expect(await listed("partner", "workflow_ops_activity", { ...leak, matterId: MATTER_PRIV })).toEqual(["act-priv"])
    expect(await listed("partner", "workflow_ops_activity", { ...leak, matterId: MATTER_LOCK })).toEqual(["act-lock"])
  })
})

describe("L1-04 a two-matter legacy output stays readable for a cleared member", () => {
  const two = { firmId: FIRM, matterId: null, classification: INTERNAL, documentIds: ["doc-two-a", "doc-two-b"] }
  const mixed = { firmId: FIRM, matterId: null, classification: INTERNAL, documentIds: ["doc-two-a", "doc-two-pr"] }

  it("a cleared member can read two documents on two matters; an uncleared member cannot", async () => {
    await allowGet("assoc", "committee_outputs", "co-two")
    await allowGet("assocTop", "committee_outputs", "co-two")
    expect(await listed("assoc", "committee_outputs", two)).toEqual(["co-two"])
    await denyGet("assoc", "committee_outputs", "co-two-pr")
    await denyList("assoc", "committee_outputs", mixed)
    await allowGet("assocTop", "committee_outputs", "co-two-pr")
    expect(await listed("assocTop", "committee_outputs", mixed)).toEqual(["co-two-pr"])
    await denyGet("clerk", "committee_outputs", "co-two")
  })

  it("a raise of one matter denies the internal member and still allows the cleared member", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "matters", MATTER_TWO), { classification: PR })
    })
    try {
      await denyGet("assoc", "committee_outputs", "co-two")
      await denyList("assoc", "committee_outputs", two)
      await allowGet("assocTop", "committee_outputs", "co-two")
      expect(await listed("assocTop", "committee_outputs", two)).toEqual(["co-two"])
    } finally {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), "matters", MATTER_TWO), { classification: INTERNAL })
      })
    }
  })

  it("a member of a tombstoned matter still cannot read the output", async () => {
    await denyGet("assoc", "committee_outputs", "co-two-tomb")
    await denyGet("clerk", "committee_outputs", "co-two-tomb")
  })
})
