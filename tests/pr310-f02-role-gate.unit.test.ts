// L-010: the Functions authority layer refuses client, intern, and accounts
// before the Next core runs. Synthetic firm only.
import { describe, expect, it } from "vitest"
import { F02_NEXT_AUTHORITY_ROUTES } from "../functions/src/http/f02NextAuthority"
import { F02_DOCUMENT_WORKFLOW } from "@/platform/authority/f02Routes"

function requireWorkflowRoute() {
  const found = F02_NEXT_AUTHORITY_ROUTES.find((entry) => entry.method === "POST" && entry.path === F02_DOCUMENT_WORKFLOW)
  if (!found) throw new Error("no document-workflow route")
  return found
}

const route = requireWorkflowRoute()

const audit = { firmId: "", target: "", allow: async () => {}, deny: async () => {} }

async function run(role: string, action: unknown) {
  const caller = { uid: "u1", firmId: "firmA", role, clearanceLevel: "confidential" }
  try {
    await route.handler.run({ caller } as never, { action, documentId: "d1", actorId: "u1" }, audit as never)
    return "NO_ERROR"
  } catch (err) {
    const error = err as { status?: number; code?: string; message?: string }
    return `${error.status ?? ""}:${error.code ?? error.message}`
  }
}

describe("f02 workflow role gate", () => {
  for (const role of ["client", "intern", "accounts"] as const) {
    for (const action of ["transition", "assign_reviewer", "review_decision"] as const) {
      it(`${role} ${action} is refused before the core`, async () => {
        expect(await run(role, action)).toBe("403:actor_role_not_allowed")
      })
    }
  }

  it("a partner is not refused by the role gate", async () => {
    expect(await run("partner", "assign_reviewer")).not.toBe("403:actor_role_not_allowed")
  })

  it("an unknown action is not refused by the role gate", async () => {
    expect(await run("intern", "nope")).not.toBe("403:actor_role_not_allowed")
  })
})
