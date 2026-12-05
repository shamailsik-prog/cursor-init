import { beforeEach, describe, expect, it } from "vitest"
import {
  consumeSecondActorApproval,
  dualControlSecondUid,
  mintSecondActorApproval,
  refuseDualControl,
  resetSecondActorApprovalsForTests,
  type SecondActorUser,
} from "@/platform/auth/secondActorApproval"
import { createMemoryTicketStore } from "@/platform/auth/secondActorTickets"
import { bodyNeedsSecondActor, type DualControlStep } from "@/platform/auth/secondActorBinding"

const partner = (id: string, firmId = "firm-1", clearanceLevel = "internal"): SecondActorUser => ({
  id,
  firmId,
  role: "partner",
  clearanceLevel,
  active: true,
})

const users = new Map<string, SecondActorUser>([
  ["uid-a", partner("uid-a")],
  ["uid-c", partner("uid-c", "firm-1", "privileged")],
  ["uid-clerk", { id: "uid-clerk", firmId: "firm-1", role: "clerk", clearanceLevel: "internal", active: true }],
  ["uid-low", partner("uid-low", "firm-1", "public")],
  ["uid-off", { ...partner("uid-off"), active: false }],
  ["uid-other", partner("uid-other", "firm-2")],
])

const bodyFor = (step: string) => ({
  action: step,
  queueId: "queue-1",
  packageId: "pkg-1",
  ownerId: "owner-1",
  attestationId: "att-1",
  disputeId: "disp-1",
  waiverId: "waiver-1",
  rebalanceId: "reb-1",
  secondReviewerId: "uid-a",
  secondApproverId: "uid-a",
  backupOwnerId: "uid-a",
  recommendedOwnerId: "uid-a",
  panelMemberIds: ["uid-a"],
})

function verify(token: string) {
  const row = users.get(token)
  if (!row) return Promise.reject(new Error("rejected"))
  return Promise.resolve({ uid: row.id, role: row.role, clearanceLevel: row.clearanceLevel, firmId: row.firmId })
}

function loadUser(uid: string) {
  return Promise.resolve(users.get(uid) ?? null)
}

async function mint(step: string, token: string, opId = "op-1", now = 1_000) {
  return mintSecondActorApproval({
    firstUid: "uid-a",
    firstFirmId: "firm-1",
    idToken: token,
    opId,
    step,
    body: bodyFor(step),
    now,
    verify,
    loadUser,
  })
}

type Issued = {
  approvalId: string
  nonce: string
  opId: string
  targetId: string
  bodyHash: string
}

function redeem(approval: Issued, step: DualControlStep, now: number, extra: Partial<Issued & { secondUid: string; firmId: string }> = {}) {
  return {
    approvalId: extra.approvalId ?? approval.approvalId,
    nonce: extra.nonce ?? approval.nonce,
    opId: extra.opId ?? approval.opId,
    step,
    firstUid: "uid-a",
    secondUid: extra.secondUid ?? "uid-c",
    firmId: extra.firmId ?? "firm-1",
    now,
    targetId: extra.targetId ?? approval.targetId,
    bodyHash: extra.bodyHash ?? approval.bodyHash,
  }
}

describe("second actor approval", () => {
  beforeEach(async () => {
    await resetSecondActorApprovalsForTests()
  })

  it("rejects the signed-in uid as the second actor", async () => {
    const result = await mint("record_closure_attestation", "uid-a")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("same_actor")
  })

  it("rejects a claim clearance above a record that is below the minimum", async () => {
    const elevated = await mintSecondActorApproval({
      firstUid: "uid-a",
      firstFirmId: "firm-1",
      idToken: "high-claim",
      opId: "op-clearance",
      step: "set_backup_owner",
      body: bodyFor("set_backup_owner"),
      now: 1_000,
      verify: async () => ({ uid: "uid-c", role: "partner", clearanceLevel: "privileged", firmId: "firm-1" }),
      loadUser: async () => ({ id: "uid-c", firmId: "firm-1", role: "partner", clearanceLevel: "public", active: true }),
    })
    expect(elevated.ok).toBe(false)
    if (!elevated.ok) expect(elevated.code).toBe("second_actor_clearance")
  })

  it("rejects a role or clearance that cannot approve the step", async () => {
    const clerk = await mint("extend_breach_waiver", "uid-clerk")
    const low = await mint("record_variance_remediation", "uid-low")
    expect(clerk.ok).toBe(false)
    expect(low.ok).toBe(false)
    if (!clerk.ok) expect(clerk.code).toBe("second_actor_role")
    if (!low.ok) expect(low.code).toBe("second_actor_clearance")
  })

  it("rejects another firm, an inactive user, and a partner claim over a clerk record", async () => {
    const other = await mint("set_backup_owner", "uid-other")
    const inactive = await mint("set_backup_owner", "uid-off")
    expect(other.ok).toBe(false)
    expect(inactive.ok).toBe(false)
    if (!other.ok) expect(other.code).toBe("second_actor_firm")
    if (!inactive.ok) expect(inactive.code).toBe("second_actor_inactive")
    const claims = await mintSecondActorApproval({
      firstUid: "uid-a",
      firstFirmId: "firm-1",
      idToken: "claim-token",
      opId: "op-claims",
      step: "set_backup_owner",
      body: bodyFor("set_backup_owner"),
      now: 1_000,
      verify: async () => ({ uid: "uid-clerk", role: "partner", clearanceLevel: "privileged", firmId: "firm-1" }),
      loadUser: async () => ({ id: "uid-clerk", firmId: "firm-1", role: "clerk", clearanceLevel: "public", active: true }),
    })
    expect(claims.ok).toBe(false)
    if (!claims.ok) expect(claims.code).toBe("second_actor_claims")
  })

  it("binds a ticket to one op and nonce and refuses a replay on another op", async () => {
    const first = await mint("record_closure_attestation", "uid-c", "op-1")
    const second = await mint("record_closure_attestation", "uid-c", "op-2")
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    const replay = await consumeSecondActorApproval(redeem(first.approval, "record_closure_attestation", 1_000, { opId: "op-2" }))
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.code).toBe("second_actor_mismatch")
    const used = await consumeSecondActorApproval(redeem(first.approval, "record_closure_attestation", 1_000))
    expect(used.ok).toBe(true)
    const again = await consumeSecondActorApproval(redeem(first.approval, "record_closure_attestation", 1_000))
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.code).toBe("second_actor_replayed")
    const other = await consumeSecondActorApproval(redeem(second.approval, "record_closure_attestation", 1_000))
    expect(other.ok).toBe(true)
  })

  it("refuses a ticket whose nonce, first actor, second actor, target, or body hash differs", async () => {
    const minted = await mint("set_backup_owner", "uid-c", "op-fields", 1_000)
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const cases = [
      redeem(minted.approval, "set_backup_owner", 1_000, { nonce: "other-nonce" }),
      redeem(minted.approval, "set_backup_owner", 1_000, { secondUid: "uid-other" }),
      { ...redeem(minted.approval, "set_backup_owner", 1_000), firstUid: "uid-other" },
      redeem(minted.approval, "set_backup_owner", 1_000, { targetId: "pkg-other" }),
      redeem(minted.approval, "set_backup_owner", 1_000, { bodyHash: "other-hash" }),
    ]
    for (const input of cases) {
      const refused = await consumeSecondActorApproval(input)
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.code).toBe("second_actor_mismatch")
    }
    const kept = await consumeSecondActorApproval(redeem(minted.approval, "set_backup_owner", 1_000))
    expect(kept.ok).toBe(true)
  })

  it("refuses an empty or missing nonce and leaves the memory ticket unused", async () => {
    const minted = await mint("set_backup_owner", "uid-c", "op-empty-nonce", 1_000)
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const body = { ...bodyFor("set_backup_owner"), backupOwnerId: "uid-c" }
    const session = { mode: "firebase", userId: "uid-a", firmId: "firm-1" }
    const missing = await refuseDualControl(session, { ...body, secondActorApproval: { ...minted.approval, nonce: undefined } })
    expect(missing?.code).toBe("second_actor_mismatch")
    const blank = await refuseDualControl(session, { ...body, secondActorApproval: { ...minted.approval, nonce: "" } })
    expect(blank?.code).toBe("second_actor_mismatch")
    const store = createMemoryTicketStore()
    const ticket = {
      approvalId: "mem-empty",
      nonce: "nonce-real",
      opId: "op-mem",
      step: "set_backup_owner" as const,
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      targetId: "pkg-1",
      bodyHash: "hash-1",
      expiresAt: 1_000 + 120_000,
      used: false,
    }
    expect((await store.issue(ticket, 1_000)).ok).toBe(true)
    const direct = await store.consume({ ...ticket, nonce: "", now: 1_000 })
    expect(direct.ok).toBe(false)
    if (!direct.ok) expect(direct.code).toBe("second_actor_mismatch")
    const after = await store.consume({ ...ticket, now: 1_000 })
    expect(after.ok).toBe(true)
    const kept = await consumeSecondActorApproval(redeem(minted.approval, "set_backup_owner", 1_000))
    expect(kept.ok).toBe(true)
  })

  it("refuses redemption when the body, the target, the step, or the firm differs", async () => {
    const minted = await mint("set_backup_owner", "uid-c", "op-hash", 1_000)
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const moved = await consumeSecondActorApproval(
      redeem(minted.approval, "set_backup_owner", 1_000, { targetId: "pkg-other", bodyHash: "not-the-issued-hash" })
    )
    expect(moved.ok).toBe(false)
    if (!moved.ok) expect(moved.code).toBe("second_actor_mismatch")
    const stepped = await consumeSecondActorApproval(redeem(minted.approval, "extend_breach_waiver", 1_000))
    expect(stepped.ok).toBe(false)
    if (!stepped.ok) expect(stepped.code).toBe("second_actor_mismatch")
    const firm = await consumeSecondActorApproval(redeem(minted.approval, "set_backup_owner", 1_000, { firmId: "firm-2" }))
    expect(firm.ok).toBe(false)
    if (!firm.ok) expect(firm.code).toBe("second_actor_mismatch")
    const kept = await consumeSecondActorApproval(redeem(minted.approval, "set_backup_owner", 1_000))
    expect(kept.ok).toBe(true)
  })

  it("refuses an expired ticket", async () => {
    const minted = await mint("set_backup_owner", "uid-c", "op-expire", 5_000)
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const expired = await consumeSecondActorApproval(redeem(minted.approval, "set_backup_owner", 5_000 + 120_000 + 1))
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.code).toBe("second_actor_expired")
  })

  it("does not share a ticket between two memory stores, and one of a race wins", async () => {
    const left = createMemoryTicketStore()
    const right = createMemoryTicketStore()
    const minted = await mintSecondActorApproval({
      firstUid: "uid-a",
      firstFirmId: "firm-1",
      idToken: "uid-c",
      opId: "op-cross",
      step: "set_backup_owner",
      body: bodyFor("set_backup_owner"),
      now: 1_000,
      store: left,
      verify,
      loadUser,
    })
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const missed = await right.consume({ ...redeem(minted.approval, "set_backup_owner", 1_000) })
    expect(missed.ok).toBe(false)
    if (!missed.ok) expect(missed.code).toBe("second_actor_unbound")
    const raced = await Promise.all(
      Array.from({ length: 20 }, () => left.consume({ ...redeem(minted.approval, "set_backup_owner", 1_000) }))
    )
    expect(raced.filter((result) => result.ok)).toHaveLength(1)
  })

  it("rate limits a first actor to ten tickets a minute", async () => {
    const results = []
    for (let i = 0; i < 11; i += 1) results.push(await mint("set_backup_owner", "uid-c", `op-rate-${i}`, 2_000))
    expect(results.slice(0, 10).every((result) => result.ok)).toBe(true)
    expect(results[10]?.ok).toBe(false)
    if (results[10] && !results[10].ok) expect(results[10].code).toBe("second_actor_rate_limited")
  })

  it("refuses a firebase dual-control body that names another uid without a ticket", async () => {
    const body = { action: "record_variance_remediation", secondApproverId: "uid-c", packageId: "pkg-1" }
    const refusal = await refuseDualControl({ mode: "firebase", userId: "uid-a", firmId: "firm-1" }, body)
    expect(refusal?.code).toBe("second_actor_unbound")
    expect(dualControlSecondUid(body)).toBeNull()
  })

  it("keeps the existing same-actor check for a firebase body that names the session uid", async () => {
    const waiver = await refuseDualControl(
      { mode: "firebase", userId: "uid-a", firmId: "firm-1" },
      { action: "extend_breach_waiver", secondApproverId: "uid-a", packageId: "pkg-1" }
    )
    expect(waiver).toBeNull()
    const backup = await refuseDualControl(
      { mode: "firebase", userId: "uid-a", firmId: "firm-1" },
      { action: "set_backup_owner", backupOwnerId: "uid-a", packageId: "pkg-1" }
    )
    expect(backup?.code).toBe("same_actor")
  })

  it("does not require a ticket in insecure-dev", async () => {
    const refusal = await refuseDualControl(
      { mode: "insecure-dev", userId: "uid-a", firmId: "firm-1" },
      { action: "record_closure_attestation", secondReviewerId: "uid-c" }
    )
    expect(refusal).toBeNull()
  })

  it("lets the designated reviewer act in their own session without a ticket", async () => {
    const body = { action: "review_closure_attestation", attestationId: "att-1" }
    const refusal = await refuseDualControl({ mode: "firebase", userId: "uid-a", firmId: "firm-1" }, body)
    expect(refusal).toBeNull()
    expect(dualControlSecondUid(body)).toBeNull()
    expect(bodyNeedsSecondActor(body, "uid-a")).toBe(false)
    const minted = await mint("review_closure_attestation", "uid-c", "op-review")
    expect(minted.ok).toBe(false)
    if (!minted.ok) expect(minted.code).toBe("second_actor_step")
  })
})
