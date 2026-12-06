import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const verifyIdToken = vi.fn()

vi.mock("firebase-admin/app", () => ({
  getApps: () => [],
  initializeApp: () => ({ name: "test-app" }),
  applicationDefault: () => ({}),
}))
vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({ verifyIdToken }),
}))

import { POST as dualControlPost } from "@/app/api/p5/dual-control/route"
import { POST as filingsPost } from "@/app/api/d4/filings/route"
import { consumeSecondActorApproval, resetSecondActorApprovalsForTests } from "@/platform/auth/secondActorApproval"
import { resetSessionStateForTests } from "@/platform/p5/session"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"

const TOKENS: Record<string, Record<string, unknown>> = {
  "token-partner-a": { uid: "partner_a", firmId: "firmA", role: "partner", clearanceLevel: "privileged-restricted" },
  "token-partner-c": { uid: "partner_c", firmId: "firmA", role: "partner", clearanceLevel: "privileged" },
}

function post(
  handler: (request: Request) => Promise<Response>,
  url: string,
  body: unknown,
  token = "token-partner-a",
  firmId = "firmA"
) {
  return handler(
    new Request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Firm-Id": firmId,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    })
  )
}

beforeEach(async () => {
  resetSessionStateForTests()
  resetRuntimeStoreForTests()
  await resetSecondActorApprovalsForTests()
  vi.stubEnv("SIKANDER_AUTH_MODE", "firebase")
  vi.stubEnv("FIREBASE_PROJECT_ID", "demo-sikander")
  getRuntimeStore().users.set("partner_c", {
    id: "partner_c",
    firmId: "firmA",
    role: "partner",
    clearanceLevel: "privileged",
    active: true,
  })
  verifyIdToken.mockReset()
  verifyIdToken.mockImplementation(async (token: string) => {
    const decoded = TOKENS[token]
    if (!decoded) throw new Error("Firebase ID token has invalid signature")
    return decoded
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetSessionStateForTests()
  resetRuntimeStoreForTests()
})

describe("second actor ticket route", () => {
  it("verifies the second token with revocation checking and ignores a body firm", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const filings = {
      action: "set_backup_owner",
      packageId: "pkg-1",
      backupOwnerId: "partner_c",
      firmId: "firmB",
    }
    const response = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "token-partner-c",
      opId: "op-firm",
      step: "set_backup_owner",
      body: filings,
    })
    expect(response.status).toBe(200)
    const approval = (await response.json()) as { approvalId: string; nonce: string; opId: string; targetId: string; bodyHash: string; secondUid: string }
    expect(verifyIdToken).toHaveBeenCalledWith("token-partner-a", true)
    expect(verifyIdToken).toHaveBeenCalledWith("token-partner-c", true)
    const used = await consumeSecondActorApproval({
      approvalId: approval.approvalId,
      nonce: approval.nonce,
      opId: approval.opId,
      step: "set_backup_owner",
      firstUid: "partner_a",
      secondUid: "partner_c",
      firmId: "firmA",
      targetId: approval.targetId,
      bodyHash: approval.bodyHash,
      now: Date.now(),
    })
    expect(used.ok).toBe(true)
    const row = getRuntimeStore().audit.find((entry) => entry.action === "second_actor_ticket")
    expect(row?.actorId).toBe("partner_a")
    expect(row?.secondActorId).toBe("partner_c")
    expect(JSON.stringify(row)).not.toContain("token-partner")
  })

  it("rejects an unverified second token and records the denial without the token", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const response = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "second-token",
      opId: "op-bad",
      step: "set_backup_owner",
      body: { action: "set_backup_owner", packageId: "pkg-1", backupOwnerId: "partner_c" },
    })
    expect(response.status).toBe(401)
    expect(verifyIdToken).toHaveBeenCalledWith("second-token", true)
    const row = getRuntimeStore().audit.find((entry) => entry.action === "second_actor_ticket")
    expect(row?.reason).toContain("denied")
    expect(row?.secondActorId).toBeUndefined()
    expect(row?.claimedSecondActorUid).toBe("partner_c")
    expect(JSON.stringify(row)).not.toContain("second-token")
  })

  it("refuses an X-Firm-Id that is not the verified firm", async () => {
    const response = await post(
      dualControlPost,
      "http://127.0.0.1/api/p5/dual-control",
      {
        idToken: "token-partner-c",
        opId: "op-header",
        step: "set_backup_owner",
        body: { action: "set_backup_owner", packageId: "pkg-1", backupOwnerId: "partner_c", firmId: "firmB" },
      },
      "token-partner-a",
      "firmB"
    )
    expect(response.status).toBe(403)
    const body = (await response.json()) as { code?: string }
    expect(body.code).toBe("FIRM_MISMATCH")
    expect(getRuntimeStore().audit.some((entry) => entry.action === "second_actor_ticket")).toBe(false)
  })

  it("the filings route refuses a different uid that has no ticket", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const response = await post(filingsPost, "http://127.0.0.1/api/d4/filings", {
      action: "set_backup_owner",
      actorId: "partner_a",
      packageId: "pkg-1",
      backupOwnerId: "partner_c",
    })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { code: string }).code).toBe("second_actor_unbound")
  })

  it("does not consume a ticket when this instance has not loaded the second actor", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const filings = {
      action: "set_backup_owner",
      actorId: "partner_a",
      packageId: "pkg-cold",
      backupOwnerId: "partner_c",
    }
    const minted = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "token-partner-c",
      opId: "op-cold",
      step: "set_backup_owner",
      body: filings,
    })
    expect(minted.status).toBe(200)
    const approval = (await minted.json()) as {
      approvalId: string
      nonce: string
      opId: string
      targetId: string
      bodyHash: string
    }
    getRuntimeStore().users.delete("partner_c")
    const response = await post(filingsPost, "http://127.0.0.1/api/d4/filings", {
      ...filings,
      secondActorApproval: approval,
    })
    expect(response.status).toBe(404)
    const denied = getRuntimeStore().audit.find((entry) => entry.action === "second_actor_ticket" && entry.reason?.includes("denied"))
    expect(denied?.secondActorId).toBeUndefined()
    expect(denied?.claimedSecondActorUid).toBe("partner_c")
    const retry = await consumeSecondActorApproval({
      approvalId: approval.approvalId,
      nonce: approval.nonce,
      opId: approval.opId,
      step: "set_backup_owner",
      firstUid: "partner_a",
      secondUid: "partner_c",
      firmId: "firmA",
      targetId: approval.targetId,
      bodyHash: approval.bodyHash,
      now: Date.now(),
    })
    expect(retry.ok).toBe(true)
  })

  it("does not consume a ticket when the filing package is missing", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const filings = {
      action: "set_backup_owner",
      actorId: "partner_a",
      packageId: "pkg-missing",
      backupOwnerId: "partner_c",
    }
    const minted = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "token-partner-c",
      opId: "op-missing",
      step: "set_backup_owner",
      body: filings,
    })
    expect(minted.status).toBe(200)
    const approval = (await minted.json()) as {
      approvalId: string
      nonce: string
      opId: string
      targetId: string
      bodyHash: string
    }
    const response = await post(filingsPost, "http://127.0.0.1/api/d4/filings", {
      ...filings,
      secondActorApproval: approval,
    })
    expect(response.status).toBe(404)
    const retry = await consumeSecondActorApproval({
      approvalId: approval.approvalId,
      nonce: approval.nonce,
      opId: approval.opId,
      step: "set_backup_owner",
      firstUid: "partner_a",
      secondUid: "partner_c",
      firmId: "firmA",
      targetId: approval.targetId,
      bodyHash: approval.bodyHash,
      now: Date.now(),
    })
    expect(retry.ok).toBe(true)
  })

  it("stamps the filings audit row with the second actor after the ticket is accepted", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const filings = {
      action: "set_backup_owner",
      actorId: "partner_a",
      packageId: "pkg-audit",
      backupOwnerId: "partner_c",
    }
    const minted = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "token-partner-c",
      opId: "op-audit",
      step: "set_backup_owner",
      body: filings,
    })
    expect(minted.status).toBe(200)
    const approval = await minted.json()
    getRuntimeStore().filingPackages.set("pkg-audit", {
      id: "pkg-audit",
      firmId: "firmA",
      matterId: "matter-audit",
      draftId: "draft-audit",
      classification: "internal",
      citationStatus: "OK",
      temporalAllOk: true,
      status: "approved",
      createdBy: "partner_a",
      createdAt: 1,
      approvedBy: "partner_a",
      approvalReason: "synthetic",
    })
    const before = getRuntimeStore().audit.length
    const response = await post(filingsPost, "http://127.0.0.1/api/d4/filings", {
      ...filings,
      secondActorApproval: approval,
    })
    expect(response.status).toBe(403)
    const created = getRuntimeStore().audit.slice(before)
    expect(created.some((entry) => entry.action === "permission_check" && entry.secondActorId === "partner_c")).toBe(true)
  })

  it("records the attempted second actor uid on a denial", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const user = getRuntimeStore().users.get("partner_c")
    if (!user) throw new Error("partner_c missing")
    getRuntimeStore().users.set("partner_c", { ...user, role: "clerk" })
    const response = await post(dualControlPost, "http://127.0.0.1/api/p5/dual-control", {
      idToken: "token-partner-c",
      opId: "op-deny",
      step: "set_backup_owner",
      body: { action: "set_backup_owner", packageId: "pkg-1", backupOwnerId: "partner_c" },
    })
    expect(response.status).toBe(403)
    const row = getRuntimeStore().audit.find((entry) => entry.action === "second_actor_ticket" && entry.reason?.includes("denied"))
    expect(row?.secondActorId).toBe("partner_c")
    expect(JSON.stringify(row)).not.toContain("token-partner")
  })
})
