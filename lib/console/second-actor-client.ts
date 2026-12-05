import { readLiveSession, refreshLiveBearerIfStale } from "@/lib/console/live-session"
import { ensureSecondActor } from "@/lib/console/second-actor-prompt"
import { bodyNeedsSecondActor, rewriteSecondActorBody } from "@/platform/auth/secondActorApproval"

export type SecondActorTicket = {
  approvalId: string
  nonce: string
  opId: string
  secondUid: string
}

type TicketFetch = (input: string, init?: RequestInit) => Promise<Response>

export async function requestSecondActorTicket(
  input: { sessionToken: string; firmId: string; idToken: string; opId: string; step: string },
  fetchImpl: TicketFetch = fetch
): Promise<SecondActorTicket> {
  const response = await fetchImpl("/api/p5/dual-control", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
      "X-Firm-Id": input.firmId,
      "Content-Type": "application/json",
      "Idempotency-Key": input.opId,
    },
    body: JSON.stringify({ idToken: input.idToken, opId: input.opId, step: input.step }),
  })
  const payload = (await response.json().catch(() => null)) as { error?: unknown; approvalId?: unknown; nonce?: unknown; opId?: unknown; secondUid?: unknown } | null
  if (!response.ok || !payload || typeof payload.approvalId !== "string" || typeof payload.nonce !== "string") {
    const message = payload && typeof payload.error === "string" ? payload.error : "Second actor approval was refused"
    throw new Error(message)
  }
  return {
    approvalId: payload.approvalId,
    nonce: payload.nonce,
    opId: typeof payload.opId === "string" ? payload.opId : input.opId,
    secondUid: typeof payload.secondUid === "string" ? payload.secondUid : "",
  }
}

/** Attach a second-actor ticket when this body is a dual-control step still naming the session. */
export async function bindSecondActorApproval(body: unknown, fetchImpl?: TicketFetch): Promise<unknown> {
  const sessionUid = readLiveSession()?.uid ?? ""
  if (!body || typeof body !== "object" || !bodyNeedsSecondActor(body, sessionUid)) return body
  await refreshLiveBearerIfStale()
  const current = readLiveSession()
  if (!current?.idToken || !current.uid || !current.firmId) {
    throw new Error("Sign in before a dual-control step")
  }
  const cred = await ensureSecondActor()
  if (cred.uid === current.uid) throw new Error("Second actor must be a different person")
  const action = (body as { action?: unknown }).action
  if (typeof action !== "string" || action === "") throw new Error("dual-control step is missing an action")
  const opId = crypto.randomUUID()
  const approval = await requestSecondActorTicket(
    {
      sessionToken: current.idToken,
      firmId: current.firmId,
      idToken: cred.idToken,
      opId,
      step: action,
    },
    fetchImpl
  )
  if (approval.secondUid !== cred.uid) throw new Error("Second actor approval does not match the signed-in approver")
  return rewriteSecondActorBody(body as Record<string, unknown>, current.uid, cred.uid, {
    approvalId: approval.approvalId,
    nonce: approval.nonce,
    opId,
  })
}
