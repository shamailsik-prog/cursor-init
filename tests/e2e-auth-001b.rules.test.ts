/**
 * AUTH-001b. List queries must not return a row get denies (L1-17). A matter-keyed
 * read follows the matter's current label (L1-18). An intern does not read documents
 * (F-D2-01). A row labelled above its matter stays unreadable (Q03-05, Q10, Q14,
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

    const docRow = (id: string, matterId: string | null, classification: string) =>
      setDoc(doc(db, "documents", id), { firmId: FIRM, matterId, classification })
    await docRow("doc-loose", null, CONFIDENTIAL)
    await docRow("doc-priv", MATTER_PRIV, INTERNAL)
    await docRow("doc-tomb", MATTER_TOMB, INTERNAL)
    await docRow("doc-in", MATTER_IN, INTERNAL)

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

    const job = (id: string, extra: Record<string, unknown>) =>
      setDoc(doc(db, "jobs", id), { firmId: FIRM, classification: CONFIDENTIAL, matterId: null, documentId: "doc-loose", engine: null, ...extra })
    await job("job-ok", {})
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
      engine: null,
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
    await denyGet("clerk", "jobs", "job-priv")
    await denyGet("clerk", "jobs", "job-tomb")
    await denyGet("clerk", "jobs", "job-engine")
    await allowGet("partner", "jobs", "job-priv")
    await denyGet("partner", "jobs", "job-engine")
    await denyList("clerk", "jobs", { firmId: FIRM, matterId: null, classification: CONFIDENTIAL })
    expect(
      await listed("clerk", "jobs", {
        firmId: FIRM,
        matterId: null,
        classification: CONFIDENTIAL,
        documentId: "doc-loose",
        engine: null,
      })
    ).toEqual(["job-ok"])
    await denyList("clerk", "jobs", {
      firmId: FIRM,
      matterId: null,
      classification: CONFIDENTIAL,
      documentId: "doc-priv",
      engine: null,
    })
    expect(
      await listed("partner", "jobs", {
        firmId: FIRM,
        matterId: null,
        classification: CONFIDENTIAL,
        documentId: "doc-priv",
        engine: null,
      })
    ).toEqual(["job-priv"])
    await allowGet("assoc", "jobs", "job-bound")
    expect(
      await listed("assoc", "jobs", { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL, engine: null })
    ).toEqual(["job-bound"])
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
    await allowGet("intern", "document_versions", "ver-bound")
    await allowGet("intern", "follow_ups", "fu-in")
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
