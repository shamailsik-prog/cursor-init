import { afterEach, describe, expect, it } from "vitest"
import {
  consumeSecondActorApproval,
  dualControlSecondUid,
  mintSecondActorApproval,
  refuseDualControl,
  resetSecondActorApprovalsForTests,
  type SecondActorUser,
} from "@/platform/auth/secondActorApproval"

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

function verify(token: string) {
  const row = users.get(token)
  if (!row) return Promise.reject(new Error("rejected"))
  return Promise.resolve({
    uid: row.id,
    role: row.role,
    clearanceLevel: row.clearanceLevel,
    firmId: row.firmId,
  })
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
    now,
    verify,
    loadUser,
  })
}

describe("second actor approval", () => {
  afterEach(() => {
    resetSecondActorApprovalsForTests()
  })

  it("rejects the signed-in uid as the second actor", async () => {
    const result = await mint("record_closure_attestation", "uid-a")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("same_actor")
  })

  it("rejects a role or clearance that cannot approve the step", async () => {
    const clerk = await mint("extend_breach_waiver", "uid-clerk")
    const low = await mint("record_variance_remediation", "uid-low")
    expect(clerk.ok).toBe(false)
    expect(low.ok).toBe(false)
    if (!clerk.ok) expect(clerk.code).toBe("second_actor_role")
    if (!low.ok) expect(low.code).toBe("second_actor_clearance")
  })

  it("binds a ticket to one op and nonce and refuses a replay on another op", async () => {
    const first = await mint("record_closure_attestation", "uid-c", "op-1")
    const second = await mint("record_closure_attestation", "uid-c", "op-2")
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    const replay = consumeSecondActorApproval({
      approvalId: first.approval.approvalId,
      nonce: first.approval.nonce,
      opId: "op-2",
      step: "record_closure_attestation",
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      now: 1_000,
    })
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.code).toBe("second_actor_mismatch")
    const used = consumeSecondActorApproval({
      approvalId: first.approval.approvalId,
      nonce: first.approval.nonce,
      opId: "op-1",
      step: "record_closure_attestation",
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      now: 1_000,
    })
    expect(used.ok).toBe(true)
    const again = consumeSecondActorApproval({
      approvalId: first.approval.approvalId,
      nonce: first.approval.nonce,
      opId: "op-1",
      step: "record_closure_attestation",
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      now: 1_000,
    })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.code).toBe("second_actor_replayed")
    const other = consumeSecondActorApproval({
      approvalId: second.approval.approvalId,
      nonce: second.approval.nonce,
      opId: "op-2",
      step: "record_closure_attestation",
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      now: 1_000,
    })
    expect(other.ok).toBe(true)
  })

  it("refuses an expired ticket", async () => {
    const minted = await mint("set_backup_owner", "uid-c", "op-expire", 5_000)
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const expired = consumeSecondActorApproval({
      approvalId: minted.approval.approvalId,
      nonce: minted.approval.nonce,
      opId: "op-expire",
      step: "set_backup_owner",
      firstUid: "uid-a",
      secondUid: "uid-c",
      firmId: "firm-1",
      now: 5_000 + 120_000 + 1,
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.code).toBe("second_actor_expired")
  })

  it("refuses a firebase dual-control body that names another uid without a ticket", async () => {
    const body = { action: "record_variance_remediation", secondApproverId: "uid-c" }
    const refusal = refuseDualControl({ mode: "firebase", userId: "uid-a", firmId: "firm-1" }, body)
    expect(refusal?.code).toBe("second_actor_unbound")
    expect(dualControlSecondUid(body)).toBeNull()
  })

  it("keeps the existing same-actor check for a firebase body that names the session uid", () => {
    const refusal = refuseDualControl(
      { mode: "firebase", userId: "uid-a", firmId: "firm-1" },
      { action: "extend_breach_waiver", secondApproverId: "uid-a" }
    )
    expect(refusal).toBeNull()
  })

  it("does not require a ticket in insecure-dev", () => {
    const refusal = refuseDualControl(
      { mode: "insecure-dev", userId: "uid-a", firmId: "firm-1" },
      { action: "record_closure_attestation", secondReviewerId: "uid-c" }
    )
    expect(refusal).toBeNull()
  })

  it("records the approved second uid for a review after the ticket is consumed", async () => {
    const minted = await mint("review_closure_attestation", "uid-c", "op-review", Date.now())
    expect(minted.ok).toBe(true)
    if (!minted.ok) return
    const body = {
      action: "review_closure_attestation",
      secondReviewerId: "uid-c",
      secondActorApproval: {
        approvalId: minted.approval.approvalId,
        nonce: minted.approval.nonce,
        opId: "op-review",
      },
    }
    const refusal = refuseDualControl({ mode: "firebase", userId: "uid-a", firmId: "firm-1" }, body)
    expect(refusal).toBeNull()
    expect(dualControlSecondUid(body)).toBe("uid-c")
  })
})
