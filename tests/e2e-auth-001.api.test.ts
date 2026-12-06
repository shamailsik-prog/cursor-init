/**
 * E2E-AUTH-001. Server guards for the five restricted collections.
 * add_member refuses a partner whose clearance is below the matter label that the
 * membership row stores. The court-ops queue hides a follow-up whose stored label
 * is above the caller and still shows an unlabeled legacy follow-up. The shared
 * decision covers internal, privileged, non-member, intern and client, for read
 * and create, on every collection.
 */
import { afterEach, describe, expect, it } from "vitest"
import { POST as MATTERS } from "@/app/api/d1/matters/route"
import { GET as COURT_OPS, POST as COURT_OPS_POST } from "@/app/api/d2/court-ops/route"
import {
  decideRestrictedRow,
  type RestrictedCollection,
  type RestrictedOp,
} from "@/platform/p5/restrictedRowAccess"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter, MembershipAssignmentError, validateMatterAssignee } from "@/services/d1-2/matters"
import type { Classification, Role } from "@/platform/spine/store"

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

afterEach(() => resetRuntimeStoreForTests())

let n = 0
const key = () => `e2ea0001-0000-4000-8000-${String(++n).padStart(12, "0")}`

function postMember(body: unknown) {
  return MATTERS(
    new Request("http://127.0.0.1/api/d1/matters", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key() },
      body: JSON.stringify(body),
    })
  )
}

function user(id: string, role: Role, clearanceLevel: Classification) {
  getRuntimeStore().users.set(id, { id, firmId: "firmA", role, clearanceLevel, active: true })
}

describe("POST /api/d1/matters add_member clearance", () => {
  function matter() {
    const store = getRuntimeStore()
    user("partner_internal", "partner", "internal")
    user("partner_priv", "partner", "privileged")
    user("partner_top", "partner", "privileged-restricted")
    user("partner_out", "partner", "privileged-restricted")
    user("assoc_member", "associate", "privileged-restricted")
    user("intern_top", "intern", "privileged-restricted")
    user("client_top", "client", "privileged-restricted")
    user("seat_staff", "associate", "internal")
    user("seat_cleared", "associate", "privileged-restricted")
    const row = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "restricted",
      courtId: "SHC",
      classification: "privileged-restricted",
    })
    addMember(store, row.id, "partner_internal", "firmA")
    addMember(store, row.id, "partner_priv", "firmA")
    addMember(store, row.id, "partner_top", "firmA")
    addMember(store, row.id, "assoc_member", "firmA")
    return row.id
  }

  async function assign(actorId: string, matterId: string, memberUserId = "seat_staff") {
    const res = await postMember({ action: "add_member", actorId, matterId, memberUserId })
    const body = (await res.json()) as { code?: string }
    return {
      status: res.status,
      code: body.code,
      seated: getRuntimeStore().members.has(getRuntimeStore().memberKey(matterId, memberUserId)),
    }
  }

  it("an internal partner who is a member cannot seat someone on a privileged-restricted matter", async () => {
    const matterId = matter()
    const result = await assign("partner_internal", matterId)
    expect(result.status).toBe(403)
    expect(result.code).toBe("clearance")
    expect(result.seated).toBe(false)
  })

  it("a privileged partner who is a member cannot seat someone on a privileged-restricted matter", async () => {
    const matterId = matter()
    const result = await assign("partner_priv", matterId)
    expect(result.status).toBe(403)
    expect(result.code).toBe("clearance")
    expect(result.seated).toBe(false)
  })

  it("a privileged-restricted partner who is a member can seat staff cleared for the matter", async () => {
    const matterId = matter()
    const result = await assign("partner_top", matterId, "seat_cleared")
    expect(result.status).toBe(200)
    expect(result.seated).toBe(true)
  })

  it("a cleared partner cannot seat an assignee below the matter", async () => {
    const matterId = matter()
    const result = await assign("partner_top", matterId, "seat_staff")
    expect(result.status).toBe(403)
    expect(result.code).toBe("assignee_clearance")
    expect(result.seated).toBe(false)
  })

  it("the assignee check matter create uses refuses a member below the matter", () => {
    const store = getRuntimeStore()
    user("seat_staff", "associate", "internal")
    user("seat_cleared", "associate", "privileged-restricted")
    expect(() => validateMatterAssignee(store, "firmA", "seat_staff", "privileged-restricted")).toThrow(
      MembershipAssignmentError
    )
    try {
      validateMatterAssignee(store, "firmA", "seat_staff", "privileged-restricted")
    } catch (err) {
      expect(err).toBeInstanceOf(MembershipAssignmentError)
      expect((err as MembershipAssignmentError).code).toBe("assignee_clearance")
    }
    expect(() => validateMatterAssignee(store, "firmA", "seat_cleared", "privileged-restricted")).not.toThrow()
  })

  it("a non-member partner is refused", async () => {
    const matterId = matter()
    const result = await assign("partner_out", matterId)
    expect(result.status).toBe(403)
    expect(result.seated).toBe(false)
  })

  it("an associate member is refused", async () => {
    const matterId = matter()
    const result = await assign("assoc_member", matterId)
    expect(result.status).toBe(403)
    expect(result.code).toBe("partner_required")
    expect(result.seated).toBe(false)
  })

  it("an intern is refused", async () => {
    const matterId = matter()
    const result = await assign("intern_top", matterId)
    expect(result.status).toBe(400)
    expect(result.seated).toBe(false)
  })

  it("a client is refused", async () => {
    const matterId = matter()
    const result = await assign("client_top", matterId)
    expect(result.status).toBe(400)
    expect(result.seated).toBe(false)
  })
})

describe("GET /api/d2/court-ops follow-up clearance", () => {
  function queue() {
    const store = getRuntimeStore()
    user("ops_internal", "associate", "internal")
    user("ops_priv", "associate", "privileged")
    user("ops_top", "associate", "privileged-restricted")
    user("ops_out", "associate", "privileged-restricted")
    user("ops_intern", "intern", "privileged-restricted")
    user("ops_client", "client", "privileged-restricted")
    const row = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "ops",
      courtId: "SHC",
      classification: "internal",
    })
    for (const id of ["ops_internal", "ops_priv", "ops_top", "ops_intern", "ops_client"]) {
      addMember(store, row.id, id, "firmA")
    }
    store.followUps.push(
      {
        id: "fu-pr",
        firmId: "firmA",
        matterId: row.id,
        courtId: "SHC",
        raw: "privileged-restricted diary",
        kind: "limitation_alert",
        status: "open",
        classification: "privileged-restricted",
      },
      {
        id: "fu-in",
        firmId: "firmA",
        matterId: row.id,
        courtId: "SHC",
        raw: "internal diary",
        kind: "limitation_alert",
        status: "open",
        classification: "internal",
      },
      {
        id: "fu-legacy",
        firmId: "firmA",
        matterId: row.id,
        courtId: "SHC",
        raw: "legacy diary",
        kind: "case_number_reject",
        status: "open",
      }
    )
    return row.id
  }

  async function ids(userId: string, matterId: string) {
    const res = await COURT_OPS(new Request(`http://127.0.0.1/api/d2/court-ops?userId=${userId}&matterId=${matterId}`))
    const body = (await res.json()) as { items?: Array<{ id: string }>; error?: string }
    return { status: res.status, ids: (body.items ?? []).map((item) => item.id), error: body.error }
  }

  it("an internal member does not see a privileged-restricted follow-up and still sees an internal and a legacy row", async () => {
    const matterId = queue()
    const result = await ids("ops_internal", matterId)
    expect(result.status).toBe(200)
    expect(result.ids).not.toContain("fu-pr")
    expect(result.ids).toContain("fu-in")
    expect(result.ids).toContain("fu-legacy")
  })

  it("a privileged member does not see a privileged-restricted follow-up", async () => {
    const matterId = queue()
    const result = await ids("ops_priv", matterId)
    expect(result.status).toBe(200)
    expect(result.ids).not.toContain("fu-pr")
    expect(result.ids).toContain("fu-in")
  })

  it("a privileged-restricted member sees the privileged-restricted follow-up", async () => {
    const matterId = queue()
    const result = await ids("ops_top", matterId)
    expect(result.status).toBe(200)
    expect(result.ids).toContain("fu-pr")
    expect(result.ids).toContain("fu-in")
    expect(result.ids).toContain("fu-legacy")
  })

  it("a non-member sees no follow-up on the matter", async () => {
    const matterId = queue()
    const result = await ids("ops_out", matterId)
    expect(result.status).toBe(200)
    expect(result.ids).toEqual([])
  })

  it("an intern is refused the queue", async () => {
    const matterId = queue()
    const result = await ids("ops_intern", matterId)
    expect(result.status).toBe(400)
  })

  it("a client is refused the queue", async () => {
    const matterId = queue()
    const result = await ids("ops_client", matterId)
    expect(result.status).toBe(400)
  })

  it("an internal member cannot acknowledge a privileged-restricted follow-up", async () => {
    queue()
    const ack = (id: string, actorId: string) =>
      COURT_OPS_POST(
        new Request("http://127.0.0.1/api/d2/court-ops", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": key() },
          body: JSON.stringify({ action: "acknowledge_item", actorId, queueType: "follow_up", id, reason: "seen" }),
        })
      )
    const denied = await ack("fu-pr", "ops_internal")
    expect(denied.status).toBe(404)
    expect(((await denied.json()) as { code?: string }).code).toBe("court_ops_item_not_found")
    const allowed = await ack("fu-in", "ops_internal")
    expect(allowed.status).toBe(200)
    const cleared = await ack("fu-pr", "ops_top")
    expect(cleared.status).toBe(200)
  })
})

describe("restricted-row decision matrix", () => {
  const PR = "privileged-restricted"
  const cases: Array<[RestrictedCollection, RestrictedOp, string, string, boolean, string | null, boolean, string]> = [
    ["propositions", "read", "associate", "internal", true, PR, false, "clearance"],
    ["propositions", "read", "associate", "privileged", true, PR, false, "clearance"],
    ["propositions", "read", "associate", PR, false, PR, false, "not-member"],
    ["propositions", "read", "intern", PR, true, PR, true, "ok"],
    ["propositions", "read", "client", PR, true, PR, false, "role"],
    ["propositions", "read", "associate", PR, true, PR, true, "ok"],
    ["propositions", "read", "associate", "internal", true, null, false, "clearance"],
    ["propositions", "create", "associate", "internal", true, PR, false, "clearance"],
    ["propositions", "create", "associate", "privileged", true, PR, false, "clearance"],
    ["propositions", "create", "associate", PR, false, PR, false, "not-member"],
    ["propositions", "create", "intern", PR, true, PR, false, "role"],
    ["propositions", "create", "client", PR, true, PR, false, "role"],
    ["propositions", "create", "associate", PR, true, PR, true, "ok"],
    ["propositions", "create", "associate", "internal", true, "internal", true, "ok"],
    ["follow_ups", "read", "associate", "internal", true, PR, false, "clearance"],
    ["follow_ups", "read", "associate", "privileged", true, PR, false, "clearance"],
    ["follow_ups", "read", "associate", PR, false, PR, false, "not-member"],
    ["follow_ups", "read", "intern", PR, true, PR, true, "ok"],
    ["follow_ups", "read", "client", PR, true, PR, false, "role"],
    ["follow_ups", "read", "clerk", PR, true, PR, true, "ok"],
    ["follow_ups", "create", "partner", PR, true, PR, false, "server-only"],
    ["follow_ups", "create", "associate", "internal", true, PR, false, "server-only"],
    ["follow_ups", "create", "intern", PR, true, PR, false, "server-only"],
    ["follow_ups", "create", "client", PR, true, PR, false, "server-only"],
    ["follow_ups", "create", "associate", PR, false, PR, false, "server-only"],
    ["intimation_register", "read", "associate", "internal", true, PR, false, "clearance"],
    ["intimation_register", "read", "partner", "privileged", true, PR, false, "clearance"],
    ["intimation_register", "read", "associate", PR, false, PR, false, "not-member"],
    ["intimation_register", "read", "intern", PR, true, PR, false, "role"],
    ["intimation_register", "read", "client", PR, true, PR, false, "role"],
    ["intimation_register", "read", "partner", PR, true, PR, true, "ok"],
    ["intimation_register", "read", "accounts", "internal", false, PR, false, "clearance"],
    ["intimation_register", "read", "accounts", PR, false, PR, true, "ok"],
    ["intimation_register", "read", "clerk", PR, true, PR, false, "role"],
    ["intimation_register", "create", "partner", PR, true, PR, false, "server-only"],
    ["intimation_register", "create", "accounts", PR, false, PR, false, "server-only"],
    ["intimation_register", "create", "intern", PR, true, PR, false, "server-only"],
    ["intimation_register", "create", "client", PR, true, PR, false, "server-only"],
    ["intimation_register", "create", "associate", "internal", true, "internal", false, "server-only"],
    ["matter_members", "read", "associate", "internal", true, PR, false, "clearance"],
    ["matter_members", "read", "associate", "privileged", true, PR, false, "clearance"],
    ["matter_members", "read", "associate", PR, false, PR, false, "not-member"],
    ["matter_members", "read", "intern", PR, true, PR, true, "ok"],
    ["matter_members", "read", "client", PR, true, PR, false, "role"],
    ["matter_members", "read", "clerk", PR, true, PR, true, "ok"],
    ["matter_members", "read", "associate", "internal", true, null, true, "ok"],
    ["matter_members", "create", "partner", "internal", true, PR, false, "clearance"],
    ["matter_members", "create", "partner", "privileged", true, PR, false, "clearance"],
    ["matter_members", "create", "partner", PR, false, PR, false, "not-member"],
    ["matter_members", "create", "intern", PR, true, PR, false, "role"],
    ["matter_members", "create", "client", PR, true, PR, false, "role"],
    ["matter_members", "create", "associate", PR, true, PR, false, "role"],
    ["matter_members", "create", "partner", PR, true, PR, true, "ok"],
    ["matter_members", "create", "partner", "internal", true, "internal", true, "ok"],
    ["routing_queue", "read", "clerk", "internal", true, PR, false, "clearance"],
    ["routing_queue", "read", "associate", "privileged", true, PR, false, "clearance"],
    ["routing_queue", "read", "associate", PR, false, PR, false, "not-member"],
    ["routing_queue", "read", "associate", PR, false, "internal", false, "not-member"],
    ["routing_queue", "read", "intern", PR, true, PR, false, "role"],
    ["routing_queue", "read", "client", PR, true, PR, false, "role"],
    ["routing_queue", "read", "clerk", PR, true, PR, true, "ok"],
    ["routing_queue", "read", "clerk", "internal", true, "internal", true, "ok"],
    ["routing_queue", "create", "clerk", PR, true, PR, false, "server-only"],
    ["routing_queue", "create", "partner", PR, true, PR, false, "server-only"],
    ["routing_queue", "create", "associate", "internal", true, PR, false, "server-only"],
    ["routing_queue", "create", "intern", PR, true, PR, false, "server-only"],
    ["routing_queue", "create", "client", PR, true, PR, false, "server-only"],
  ]

  it.each(cases)(
    "%s %s role=%s clearance=%s member=%s label=%s",
    (collection, op, role, clearanceLevel, member, classification, allow, reason) => {
      const decision = decideRestrictedRow({
        collection,
        op,
        role,
        clearanceLevel,
        member,
        classification,
      })
      expect(decision.allow).toBe(allow)
      expect(decision.reason).toBe(reason)
    }
  )
})
