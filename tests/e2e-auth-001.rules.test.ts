/**
 * E2E-AUTH-001. Client SDK rules for privileged-restricted rows.
 * A member whose clearance is internal or privileged is refused a privileged-restricted
 * proposition, follow-up, intimation row, membership row and routing row. routing_queue
 * is member-only (clerk, partner, associate). Client creates of follow-ups, the intimation
 * register and the routing queue stay closed. An unlabeled membership row stays readable
 * on get. A membership list has to constrain classification. A membership or proposition
 * label has to equal the matter's label. A routing row with no matter stays unreadable.
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import {
  collection,
  doc,
  getDoc,
  deleteDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore"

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
const FIRM = "auth001"
const MATTER = "auth001m"
const MATTER_IN = "auth001i"
const MATTER_PRIV = "auth001p"
const MATTER_DEAD = "auth001d"
const MATTER_RAISE = "auth001r"
const PR = "privileged-restricted"
const INTERNAL = "internal"
const PRIVILEGED = "privileged"

type Actor = { uid: string; role: string; clearanceLevel: string; member: boolean }

const ACTORS = {
  internalAssoc: { uid: "a-internal-assoc", role: "associate", clearanceLevel: INTERNAL, member: true },
  internalPartner: { uid: "a-internal-partner", role: "partner", clearanceLevel: INTERNAL, member: true },
  internalClerk: { uid: "a-internal-clerk", role: "clerk", clearanceLevel: INTERNAL, member: true },
  privAssoc: { uid: "a-priv-assoc", role: "associate", clearanceLevel: "privileged", member: true },
  privPartner: { uid: "a-priv-partner", role: "partner", clearanceLevel: "privileged", member: true },
  topAssoc: { uid: "a-top-assoc", role: "associate", clearanceLevel: PR, member: true },
  topPartner: { uid: "a-top-partner", role: "partner", clearanceLevel: PR, member: true },
  topClerk: { uid: "a-top-clerk", role: "clerk", clearanceLevel: PR, member: true },
  internTop: { uid: "a-intern-top", role: "intern", clearanceLevel: PR, member: true },
  clientTop: { uid: "a-client-top", role: "client", clearanceLevel: PR, member: true },
  outsider: { uid: "a-outsider", role: "associate", clearanceLevel: PR, member: false },
  accountsInternal: { uid: "a-accounts-in", role: "accounts", clearanceLevel: INTERNAL, member: false },
  accountsTop: { uid: "a-accounts-top", role: "accounts", clearanceLevel: PR, member: false },
  publicAssoc: { uid: "a-public-assoc", role: "associate", clearanceLevel: "public", member: true },
  confPartner: { uid: "a-conf-partner", role: "partner", clearanceLevel: "confidential", member: true },
} as const satisfies Record<string, Actor>

type ActorKey = keyof typeof ACTORS

let env: RulesTestEnvironment
let seat = 0

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-e2e-auth-001",
    firestore: { rules: RULES },
  })
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", MATTER), {
      firmId: FIRM,
      title: "restricted matter",
      classification: PR,
      clientId: "c",
    })
    await setDoc(doc(db, "matters", MATTER_IN), {
      firmId: FIRM,
      title: "internal matter",
      classification: INTERNAL,
      clientId: "c",
    })
    await setDoc(doc(db, "matters", MATTER_PRIV), {
      firmId: FIRM,
      title: "privileged matter",
      classification: PRIVILEGED,
      clientId: "c",
    })
    const writes: Array<Promise<unknown>> = []
    for (const actor of Object.values(ACTORS)) {
      writes.push(
        setDoc(doc(db, "users", actor.uid), {
          active: true,
          firmId: FIRM,
          role: actor.role,
          clearanceLevel: actor.clearanceLevel,
        })
      )
      if (actor.member) {
        writes.push(
          setDoc(doc(db, "matter_members", `${MATTER}_${actor.uid}`), {
            firmId: FIRM,
            matterId: MATTER,
            userId: actor.uid,
          })
        )
      }
    }
    for (const uid of [ACTORS.internalAssoc.uid, ACTORS.internalPartner.uid]) {
      writes.push(
        setDoc(doc(db, "matter_members", `${MATTER_IN}_${uid}`), {
          firmId: FIRM,
          matterId: MATTER_IN,
          userId: uid,
        })
      )
    }
    for (const uid of [ACTORS.topPartner.uid, ACTORS.confPartner.uid]) {
      writes.push(
        setDoc(doc(db, "matter_members", `${MATTER_PRIV}_${uid}`), {
          firmId: FIRM,
          matterId: MATTER_PRIV,
          userId: uid,
          classification: PRIVILEGED,
        })
      )
    }
    for (let i = 0; i < 40; i += 1) {
      const uid = `seat-${i}`
      writes.push(
        setDoc(doc(db, "users", uid), {
          active: true,
          firmId: FIRM,
          role: "associate",
          clearanceLevel: PR,
        })
      )
    }
    const labeled = (classification: string) => ({ firmId: FIRM, matterId: MATTER, classification })
    writes.push(setDoc(doc(db, "propositions", "prop-pr"), labeled(PR)))
    writes.push(setDoc(doc(db, "propositions", "prop-in"), labeled(INTERNAL)))
    writes.push(setDoc(doc(db, "follow_ups", "fu-pr"), labeled(PR)))
    writes.push(setDoc(doc(db, "follow_ups", "fu-in"), labeled(INTERNAL)))
    writes.push(setDoc(doc(db, "intimation_register", "ir-pr"), { ...labeled(PR), status: "asked" }))
    writes.push(setDoc(doc(db, "intimation_register", "ir-in"), { ...labeled(INTERNAL), status: "asked" }))
    writes.push(setDoc(doc(db, "routing_queue", "rq-pr"), labeled(PR)))
    writes.push(setDoc(doc(db, "routing_queue", "rq-in"), labeled(INTERNAL)))
    writes.push(setDoc(doc(db, "routing_queue", "rq-null"), { firmId: FIRM, matterId: null, classification: INTERNAL }))
    writes.push(setDoc(doc(db, "propositions", "prop-floor"), { firmId: FIRM, matterId: MATTER_IN, classification: INTERNAL }))
    writes.push(
      setDoc(doc(db, "matters", MATTER_DEAD), {
        firmId: FIRM,
        title: "tombstoned matter",
        classification: INTERNAL,
        clientId: "c",
      })
    )
    writes.push(
      setDoc(doc(db, "matter_members", `${MATTER_DEAD}_${ACTORS.internalAssoc.uid}`), {
        firmId: FIRM,
        matterId: MATTER_DEAD,
        userId: ACTORS.internalAssoc.uid,
      })
    )
    writes.push(setDoc(doc(db, "matter_tombstones", MATTER_DEAD), { firmId: FIRM, matterId: MATTER_DEAD }))
    writes.push(setDoc(doc(db, "follow_ups", "fu-dead"), { firmId: FIRM, matterId: MATTER_DEAD, classification: INTERNAL }))
    writes.push(setDoc(doc(db, "intimation_register", "ir-dead"), { firmId: FIRM, matterId: MATTER_DEAD, classification: INTERNAL, status: "asked" }))
    writes.push(setDoc(doc(db, "routing_queue", "rq-dead"), { firmId: FIRM, matterId: MATTER_DEAD, classification: INTERNAL }))
    writes.push(setDoc(doc(db, "propositions", "prop-dead"), { firmId: FIRM, matterId: MATTER_DEAD, classification: INTERNAL }))
    writes.push(
      setDoc(doc(db, "matter_members", `${MATTER_DEAD}_${ACTORS.topPartner.uid}`), {
        firmId: FIRM,
        matterId: MATTER_DEAD,
        userId: ACTORS.topPartner.uid,
        classification: INTERNAL,
      })
    )
    writes.push(
      setDoc(doc(db, "matters", MATTER_RAISE), {
        firmId: FIRM,
        title: "label will rise",
        classification: INTERNAL,
        clientId: "c",
      })
    )
    for (const uid of [ACTORS.internalAssoc.uid, ACTORS.topAssoc.uid]) {
      writes.push(
        setDoc(doc(db, "matter_members", `${MATTER_RAISE}_${uid}`), {
          firmId: FIRM,
          matterId: MATTER_RAISE,
          userId: uid,
          classification: INTERNAL,
        })
      )
    }
    writes.push(setDoc(doc(db, "follow_ups", "fu-raise"), { firmId: FIRM, matterId: MATTER_RAISE, classification: INTERNAL }))
    writes.push(setDoc(doc(db, "intimation_register", "ir-raise"), { firmId: FIRM, matterId: MATTER_RAISE, classification: INTERNAL, status: "asked" }))
    writes.push(setDoc(doc(db, "routing_queue", "rq-raise"), { firmId: FIRM, matterId: MATTER_RAISE, classification: INTERNAL }))
    writes.push(
      setDoc(doc(db, "users", "seat-tomb"), {
        active: true,
        firmId: FIRM,
        role: "associate",
        clearanceLevel: PR,
      })
    )
    writes.push(
      setDoc(doc(db, "users", "seat-live"), {
        active: true,
        firmId: FIRM,
        role: "associate",
        clearanceLevel: PR,
      })
    )
    writes.push(setDoc(doc(db, "clients", "cl-open"), { firmId: FIRM, name: "Unlabeled client" }))
    writes.push(setDoc(doc(db, "clients", "cl-pr"), { firmId: FIRM, name: "Restricted client", classification: PR }))
    writes.push(setDoc(doc(db, "clients", "cl-in"), { firmId: FIRM, name: "Internal client", classification: INTERNAL }))
    writes.push(
      setDoc(doc(db, "users", "seat-low"), {
        active: true,
        firmId: FIRM,
        role: "associate",
        clearanceLevel: INTERNAL,
      })
    )
    writes.push(
      setDoc(doc(db, "matter_members", `${MATTER}_seat-pr`), {
        firmId: FIRM,
        matterId: MATTER,
        userId: "seat-pr",
        classification: PR,
      })
    )
    writes.push(
      setDoc(doc(db, "matter_members", `${MATTER}_legacy-note`), {
        firmId: FIRM,
        matterId: MATTER,
        userId: "legacy-note",
      })
    )
    await Promise.all(writes)
  })
}, 120_000)

afterAll(async () => {
  await env?.cleanup()
})

async function client(key: ActorKey) {
  const actor = ACTORS[key]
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

async function expectOp(op: Promise<unknown>, expected: "allow" | "deny") {
  if (expected === "allow") await assertSucceeds(op)
  else await assertFails(op)
}

function read(key: ActorKey, collectionName: string, id: string) {
  return client(key).then((db) => getDoc(doc(db, collectionName, id)))
}

function listWhere(key: ActorKey, collectionName: string, classification: string, matterId = MATTER) {
  return client(key).then((db) =>
    getDocs(
      query(
        collection(db, collectionName),
        where("firmId", "==", FIRM),
        where("matterId", "==", matterId),
        where("classification", "==", classification)
      )
    )
  )
}

function listMembersUnfiltered(key: ActorKey, matterId = MATTER) {
  return client(key).then((db) =>
    getDocs(
      query(collection(db, "matter_members"), where("firmId", "==", FIRM), where("matterId", "==", matterId))
    )
  )
}

function createProposition(key: ActorKey, classification: string, matterId = MATTER, firmId = FIRM) {
  const id = `prop-new-${seat}`
  seat += 1
  return client(key).then((db) =>
    setDoc(doc(db, "propositions", id), { firmId, matterId, classification })
  )
}

function createServerOnly(key: ActorKey, collectionName: string) {
  const id = `${collectionName}-new-${seat}`
  seat += 1
  return client(key).then((db) =>
    setDoc(doc(db, collectionName, id), { firmId: FIRM, matterId: MATTER, classification: PR })
  )
}

function seatOn(key: ActorKey, assignee: string, matterId: string) {
  const actor = ACTORS[key]
  return client(key).then((db) =>
    setDoc(doc(db, "matter_members", `${matterId}_${assignee}`), {
      firmId: FIRM,
      matterId,
      userId: assignee,
      addedBy: actor.uid,
      classification: INTERNAL,
      createdAt: serverTimestamp(),
    })
  )
}

function createMembership(key: ActorKey, classification: string, matterId = MATTER) {
  const assignee = `seat-${seat}`
  seat += 1
  const actor = ACTORS[key]
  return client(key).then((db) =>
    setDoc(doc(db, "matter_members", `${matterId}_${assignee}`), {
      firmId: FIRM,
      matterId,
      userId: assignee,
      addedBy: actor.uid,
      classification,
      createdAt: serverTimestamp(),
    })
  )
}

describe("E2E-AUTH-001 privileged-restricted reads", () => {
  const cases: Array<[string, string, ActorKey, "allow" | "deny"]> = [
    ["propositions", "prop-pr", "internalAssoc", "deny"],
    ["propositions", "prop-pr", "privAssoc", "deny"],
    ["propositions", "prop-pr", "internalPartner", "deny"],
    ["propositions", "prop-pr", "topAssoc", "allow"],
    ["propositions", "prop-pr", "topClerk", "allow"],
    ["propositions", "prop-pr", "internTop", "allow"],
    ["propositions", "prop-pr", "clientTop", "deny"],
    ["propositions", "prop-pr", "outsider", "deny"],
    ["propositions", "prop-in", "internalAssoc", "deny"],
    ["propositions", "prop-floor", "internalAssoc", "allow"],
    ["follow_ups", "fu-pr", "internalAssoc", "deny"],
    ["follow_ups", "fu-pr", "privAssoc", "deny"],
    ["follow_ups", "fu-pr", "topAssoc", "allow"],
    ["follow_ups", "fu-pr", "internTop", "allow"],
    ["follow_ups", "fu-pr", "topClerk", "allow"],
    ["follow_ups", "fu-pr", "clientTop", "deny"],
    ["follow_ups", "fu-pr", "outsider", "deny"],
    ["follow_ups", "fu-in", "internalAssoc", "deny"],
    ["follow_ups", "fu-in", "topAssoc", "allow"],
    ["intimation_register", "ir-pr", "internalAssoc", "deny"],
    ["intimation_register", "ir-pr", "privPartner", "deny"],
    ["intimation_register", "ir-pr", "accountsInternal", "deny"],
    ["intimation_register", "ir-pr", "topPartner", "allow"],
    ["intimation_register", "ir-pr", "topAssoc", "allow"],
    ["intimation_register", "ir-pr", "accountsTop", "allow"],
    ["intimation_register", "ir-pr", "topClerk", "deny"],
    ["intimation_register", "ir-pr", "internTop", "deny"],
    ["intimation_register", "ir-pr", "clientTop", "deny"],
    ["intimation_register", "ir-pr", "outsider", "deny"],
    ["intimation_register", "ir-in", "accountsInternal", "deny"],
    ["intimation_register", "ir-in", "internalPartner", "deny"],
    ["intimation_register", "ir-in", "accountsTop", "allow"],
    ["intimation_register", "ir-in", "topPartner", "allow"],
    ["matter_members", `${MATTER}_seat-pr`, "internalAssoc", "deny"],
    ["matter_members", `${MATTER}_seat-pr`, "privAssoc", "deny"],
    ["matter_members", `${MATTER}_seat-pr`, "topAssoc", "allow"],
    ["matter_members", `${MATTER}_seat-pr`, "internTop", "allow"],
    ["matter_members", `${MATTER}_seat-pr`, "topClerk", "allow"],
    ["matter_members", `${MATTER}_seat-pr`, "clientTop", "deny"],
    ["matter_members", `${MATTER}_seat-pr`, "outsider", "deny"],
    ["matter_members", `${MATTER}_seat-pr`, "accountsTop", "deny"],
    ["matter_members", `${MATTER}_legacy-note`, "internalAssoc", "deny"],
    ["matter_members", `${MATTER}_legacy-note`, "topAssoc", "allow"],
    ["routing_queue", "rq-pr", "outsider", "deny"],
    ["routing_queue", "rq-pr", "internalClerk", "deny"],
    ["routing_queue", "rq-pr", "privAssoc", "deny"],
    ["routing_queue", "rq-pr", "topClerk", "allow"],
    ["routing_queue", "rq-pr", "topAssoc", "allow"],
    ["routing_queue", "rq-pr", "internTop", "deny"],
    ["routing_queue", "rq-pr", "clientTop", "deny"],
    ["routing_queue", "rq-in", "internalClerk", "deny"],
    ["routing_queue", "rq-in", "topClerk", "allow"],
    ["routing_queue", "rq-in", "outsider", "deny"],
  ]

  it.each(cases)("%s/%s %s %s", async (collectionName, id, actor, expected) => {
    await expectOp(read(actor, collectionName, id), expected)
  })

  it("an internal member is refused the privileged-restricted matter itself", async () => {
    await assertFails(read("internalAssoc", "matters", MATTER))
  })
})

describe("E2E-AUTH-001 privileged-restricted lists", () => {
  const cases: Array<[string, ActorKey, string, "allow" | "deny"]> = [
    ["propositions", "internalAssoc", PR, "deny"],
    ["propositions", "topAssoc", PR, "allow"],
    ["follow_ups", "internalAssoc", PR, "deny"],
    ["follow_ups", "internTop", PR, "allow"],
    ["intimation_register", "accountsInternal", PR, "deny"],
    ["intimation_register", "accountsTop", PR, "allow"],
    ["intimation_register", "internalPartner", PR, "deny"],
    ["routing_queue", "outsider", PR, "deny"],
    ["routing_queue", "internalClerk", PR, "deny"],
    ["routing_queue", "topClerk", PR, "allow"],
    ["routing_queue", "outsider", INTERNAL, "deny"],
    ["matter_members", "internalAssoc", PR, "deny"],
    ["matter_members", "topAssoc", PR, "allow"],
    ["matter_members", "internTop", PR, "allow"],
    ["matter_members", "clientTop", PR, "deny"],
    ["matter_members", "outsider", PR, "deny"],
  ]

  it.each(cases)("list %s as %s where classification=%s %s", async (collectionName, actor, label, expected) => {
    await expectOp(listWhere(actor, collectionName, label), expected)
  })
})

describe("E2E-AUTH-001 creates", () => {
  const propositions: Array<[ActorKey, string, "allow" | "deny"]> = [
    ["internalAssoc", PR, "deny"],
    ["privAssoc", PR, "deny"],
    ["topAssoc", PR, "allow"],
    ["topPartner", PR, "allow"],
    ["internalAssoc", INTERNAL, "deny"],
    ["internTop", PR, "deny"],
    ["topClerk", PR, "deny"],
    ["clientTop", PR, "deny"],
    ["outsider", PR, "deny"],
  ]

  it.each(propositions)("proposition create %s classification=%s %s", async (actor, classification, expected) => {
    await expectOp(createProposition(actor, classification), expected)
  })

  const memberships: Array<[ActorKey, string, "allow" | "deny"]> = [
    ["internalPartner", PR, "deny"],
    ["privPartner", PR, "deny"],
    ["topPartner", PR, "allow"],
    ["internalPartner", INTERNAL, "deny"],
    ["topAssoc", PR, "deny"],
    ["internTop", PR, "deny"],
    ["clientTop", PR, "deny"],
    ["outsider", PR, "deny"],
  ]

  it.each(memberships)("membership create %s classification=%s %s", async (actor, classification, expected) => {
    await expectOp(createMembership(actor, classification), expected)
  })

  const closed: Array<[ActorKey, string]> = [
    ["topPartner", "follow_ups"],
    ["internalAssoc", "follow_ups"],
    ["internTop", "follow_ups"],
    ["clientTop", "follow_ups"],
    ["outsider", "follow_ups"],
    ["topPartner", "intimation_register"],
    ["accountsTop", "intimation_register"],
    ["internalPartner", "intimation_register"],
    ["internTop", "intimation_register"],
    ["clientTop", "intimation_register"],
    ["topClerk", "routing_queue"],
    ["outsider", "routing_queue"],
    ["internalClerk", "routing_queue"],
    ["internTop", "routing_queue"],
    ["clientTop", "routing_queue"],
  ]

  it.each(closed)("%s cannot create %s", async (actor, collectionName) => {
    await assertFails(createServerOnly(actor, collectionName))
  })
})

describe("E2E-AUTH-001 L2 list, label equality, routing without a matter", () => {
  it.each(["internalAssoc", "publicAssoc", "confPartner"] as const)(
    "%s listing matter_members without a classification filter is denied",
    async (actor) => {
      await assertFails(listMembersUnfiltered(actor))
    }
  )

  it("a cleared member listing privileged-restricted membership is allowed", async () => {
    await assertSucceeds(listWhere("topAssoc", "matter_members", PR))
  })

  it("a confidential partner cannot seat a member below a privileged matter", async () => {
    await assertFails(createMembership("confPartner", "confidential", MATTER_PRIV))
  })

  it("a cleared partner seats a member at the privileged matter's label", async () => {
    await assertSucceeds(createMembership("topPartner", PRIVILEGED, MATTER_PRIV))
  })

  it("a membership update to a label other than the matter's is denied", async () => {
    const id = `${MATTER_PRIV}_seat-low`
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "matter_members", id), {
        firmId: FIRM,
        matterId: MATTER_PRIV,
        userId: "seat-low",
        classification: "confidential",
      })
    })
    const db = await client("topPartner")
    await assertFails(updateDoc(doc(db, "matter_members", id), { classification: "confidential" }))
    await assertSucceeds(updateDoc(doc(db, "matter_members", id), { classification: PRIVILEGED }))
  })

  it("an internal member reads and creates an internal proposition on an internal matter", async () => {
    await assertSucceeds(read("internalAssoc", "propositions", "prop-floor"))
    await assertSucceeds(createProposition("internalAssoc", INTERNAL, MATTER_IN))
  })

  it("a proposition label other than the matter's is rejected", async () => {
    await assertFails(createProposition("topAssoc", INTERNAL))
  })

  it("a cleared partner cannot seat an assignee below the matter", async () => {
    const actor = ACTORS.topPartner
    await assertFails(
      client("topPartner").then((db) =>
        setDoc(doc(db, "matter_members", `${MATTER}_seat-low`), {
          firmId: FIRM,
          matterId: MATTER,
          userId: "seat-low",
          addedBy: actor.uid,
          classification: PR,
          createdAt: serverTimestamp(),
        })
      )
    )
  })

  it("a membership create without a classification is denied", async () => {
    const assignee = `seat-${seat}`
    seat += 1
    const actor = ACTORS.topPartner
    await assertFails(
      client("topPartner").then((db) =>
        setDoc(doc(db, "matter_members", `${MATTER}_${assignee}`), {
          firmId: FIRM,
          matterId: MATTER,
          userId: assignee,
          addedBy: actor.uid,
          createdAt: serverTimestamp(),
        })
      )
    )
  })

  it("a client cannot delete a membership, including a partner cleared for the matter", async () => {
    const id = `${MATTER}_seat-drop`
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "matter_members", id), {
        firmId: FIRM,
        matterId: MATTER,
        userId: "seat-drop",
        classification: PR,
      })
    })
    await assertFails(client("confPartner").then((db) => deleteDoc(doc(db, "matter_members", id))))
    await assertFails(client("topPartner").then((db) => deleteDoc(doc(db, "matter_members", id))))
    let stillExists = false
    await env.withSecurityRulesDisabled(async (ctx) => {
      stillExists = (await getDoc(doc(ctx.firestore(), "matter_members", id))).exists()
    })
    expect(stillExists).toBe(true)
  })

  it("a member cannot read a tombstoned matter, and cannot create a proposition on it", async () => {
    await assertFails(read("internalAssoc", "matters", MATTER_DEAD))
    await assertSucceeds(read("internalAssoc", "matters", MATTER_IN))
    await assertFails(createProposition("internalAssoc", INTERNAL, MATTER_DEAD))
  })

  it("a proposition create whose firmId is not the matter's is denied", async () => {
    await assertFails(createProposition("topAssoc", PR, MATTER, "other-firm"))
  })

  it("an uncleared member cannot patch a proposition they are not cleared for", async () => {
    await assertFails(
      client("internalAssoc").then((db) => updateDoc(doc(db, "propositions", "prop-pr"), { supersededBy: "later" }))
    )
    await assertSucceeds(
      client("topAssoc").then((db) => updateDoc(doc(db, "propositions", "prop-pr"), { supersededBy: "later" }))
    )
  })

  it("a routing row with a null matterId stays unreadable", async () => {
    await assertFails(read("topClerk", "routing_queue", "rq-null"))
    await assertFails(read("topPartner", "routing_queue", "rq-null"))
    await assertFails(
      client("topClerk").then((db) =>
        getDocs(query(collection(db, "routing_queue"), where("firmId", "==", FIRM), where("matterId", "==", null)))
      )
    )
  })
})

describe("E2E-AUTH-001 L1-11 label cascade", () => {
  const rows: Array<[string, string]> = [
    ["matter_members", `${MATTER_RAISE}_${ACTORS.internalAssoc.uid}`],
    ["follow_ups", "fu-raise"],
    ["intimation_register", "ir-raise"],
    ["routing_queue", "rq-raise"],
  ]

  it("L1-11 raising the matter label denies an under-cleared member each child collection, get and list", async () => {
    for (const [collectionName, id] of rows) {
      await assertSucceeds(read("internalAssoc", collectionName, id))
      await assertSucceeds(listWhere("internalAssoc", collectionName, INTERNAL, MATTER_RAISE))
    }
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "matters", MATTER_RAISE), { classification: "privileged" })
    })
    for (const [collectionName, id] of rows) {
      await assertFails(read("internalAssoc", collectionName, id))
      await assertFails(listWhere("internalAssoc", collectionName, INTERNAL, MATTER_RAISE))
      await assertSucceeds(read("topAssoc", collectionName, id))
      await assertSucceeds(listWhere("topAssoc", collectionName, INTERNAL, MATTER_RAISE))
    }
  })
})

describe("E2E-AUTH-001 L2-06 clients list", () => {
  function listClients(key: ActorKey, classification?: string) {
    return client(key).then((db) => {
      const filters = [where("firmId", "==", FIRM)]
      if (classification !== undefined) filters.push(where("classification", "==", classification))
      return getDocs(query(collection(db, "clients"), ...filters))
    })
  }

  it("L2-06 a clients list has no unlabeled escape", async () => {
    await assertSucceeds(read("internalAssoc", "clients", "cl-open"))
    await assertFails(read("internalAssoc", "clients", "cl-pr"))
    await assertSucceeds(read("topAssoc", "clients", "cl-pr"))
    await assertFails(listClients("topAssoc"))
    await assertFails(listClients("internalAssoc"))
    await assertFails(listClients("internalAssoc", PR))
    await assertSucceeds(listClients("topAssoc", PR))
    await assertSucceeds(listClients("internalAssoc", INTERNAL))
  })
})

describe("E2E-AUTH-001 tombstoned matter children", () => {
  const rows: Array<[string, string]> = [
    ["matter_members", `${MATTER_DEAD}_${ACTORS.internalAssoc.uid}`],
    ["follow_ups", "fu-dead"],
    ["intimation_register", "ir-dead"],
    ["routing_queue", "rq-dead"],
    ["propositions", "prop-dead"],
  ]

  it("denies membership create on a tombstoned matter and denies reads of its child rows", async () => {
    for (const [collectionName, id] of rows) {
      await assertFails(read("internalAssoc", collectionName, id))
    }
    await assertFails(listWhere("internalAssoc", "follow_ups", INTERNAL, MATTER_DEAD))
    await assertFails(listWhere("internalAssoc", "intimation_register", INTERNAL, MATTER_DEAD))
    await assertFails(listWhere("internalAssoc", "routing_queue", INTERNAL, MATTER_DEAD))
    await assertFails(listWhere("internalAssoc", "matter_members", INTERNAL, MATTER_DEAD))
    await assertFails(listWhere("internalAssoc", "propositions", INTERNAL, MATTER_DEAD))
    await assertFails(seatOn("topPartner", "seat-tomb", MATTER_DEAD))
    await assertSucceeds(seatOn("internalPartner", "seat-live", MATTER_IN))
    await assertSucceeds(read("internalAssoc", "propositions", "prop-floor"))
  })
})

describe("E2E-AUTH-001 rules file pins the collections", () => {
  it("names the five collections", () => {
    for (const name of ["propositions", "follow_ups", "intimation_register", "matter_members", "routing_queue"]) {
      expect(RULES).toContain(`match /${name}/{id}`)
    }
  })
})
