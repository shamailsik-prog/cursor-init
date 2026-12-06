/**
 * AUTH-004: an associate or clerk who calls approveDraft is a role refusal,
 * including when resultId is not a string. A partner's bad resultId stays a
 * validation error. No Firestore read happens for either refusal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { approveDraftOp } from "../src/d4/gateOps"
import type { Caller } from "../src/p5/auth"

function clearProviderKeys(): void {
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

clearProviderKeys()

const audit = { firmId: "", target: "" }

function caller(role: Caller["role"]): Caller {
  return { uid: "uid-1", firmId: "firm-1", role, clearanceLevel: "privileged" }
}

function run(role: Caller["role"], resultId: unknown = 7) {
  return approveDraftOp.run(
    { caller: caller(role), secondFactor: false },
    { draftId: "draft-1", version: 1, resultId },
    audit as never
  )
}

describe("approveDraft role refusal", () => {
  beforeEach(() => {
    clearProviderKeys()
    vi.restoreAllMocks()
  })

  it("an associate with a non-string resultId is 403 role_not_permitted", async () => {
    await expect(run("associate", 7)).rejects.toMatchObject({ status: 403, code: "role_not_permitted" })
  })

  it("a clerk with a non-string resultId is 403 role_not_permitted", async () => {
    await expect(run("clerk", 7)).rejects.toMatchObject({ status: 403, code: "role_not_permitted" })
  })

  it("a partner with a non-string resultId stays 400 invalid_result_id", async () => {
    await expect(run("partner", 7)).rejects.toMatchObject({ status: 400, code: "invalid_result_id" })
  })

  it("a malformed review checklist is still 400 before the role refusal", async () => {
    await expect(
      approveDraftOp.run(
        { caller: caller("associate"), secondFactor: false },
        { draftId: "draft-1", version: 1, resultId: 7, reviewChecklist: "all done" },
        audit as never
      )
    ).rejects.toMatchObject({ status: 400, code: "invalid_review_checklist" })
  })
})
