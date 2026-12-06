import { FeatureDisabledError } from "@/app/ops/api-call-helpers"
import { readLiveSession, refreshLiveBearerIfStale } from "@/lib/console/live-session"
import { discardSecondActorAuth } from "@/lib/console/second-actor-auth"
import { ensureSecondActor } from "@/lib/console/second-actor-prompt"
import {
  bodyNeedsSecondActor,
  canonicalDualControlBody,
  dualControlTargetId,
  isMintedDualControlStep,
  rewriteSecondActorBody,
  rewriteSecondActorIdentity,
} from "@/platform/auth/secondActorBinding"

const mintInflight = new Map<string, Promise<unknown>>()

export type SecondActorTicket = {
  approvalId: string
  nonce: string
  opId: string
  secondUid: string
}

type TicketFetch = (input: string, init?: RequestInit) => Promise<Response>

export async function requestSecondActorTicket(
  input: {
    sessionToken: string
    firmId: string
    idToken: string
    opId: string
    step: string
    body: Record<string, unknown>
  },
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
    body: JSON.stringify({ idToken: input.idToken, opId: input.opId, step: input.step, body: input.body }),
  })
  const payload = (await response.json().catch(() => null)) as
    | { error?: unknown; approvalId?: unknown; nonce?: unknown; opId?: unknown; secondUid?: unknown }
    | null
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

/** Ask the server whether this action is live. A switched-off action throws before any prompt or ticket. */
export async function assertDualControlLive(
  input: { sessionToken: string; firmId: string; step: string; label?: string },
  fetchImpl: TicketFetch = fetch
): Promise<void> {
  const response = await fetchImpl("/api/p5/dual-control", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
      "X-Firm-Id": input.firmId,
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify({ preflight: true, step: input.step }),
  })
  const payload = (await response.json().catch(() => null)) as { error?: unknown; flag?: unknown; live?: unknown } | null
  if (response.status === 404 && payload && payload.error === "feature_disabled") {
    const flag = typeof payload.flag === "string" && payload.flag.trim() !== "" ? payload.flag : "feature flag"
    throw new FeatureDisabledError(input.label || input.step, flag)
  }
  if (!response.ok || !payload || payload.live !== true) {
    const message = payload && typeof payload.error === "string" ? payload.error : "Second actor approval was refused"
    throw new Error(message)
  }
}

/** Attach a second-actor ticket when this body is a dual-control step still naming the session. */
export function bindSecondActorApproval(body: unknown, fetchImpl?: TicketFetch, stepLabel?: string): Promise<unknown> {
  const before = readLiveSession()
  const sessionUid = before?.uid ?? ""
  if (!body || typeof body !== "object" || !bodyNeedsSecondActor(body, sessionUid)) return Promise.resolve(body)
  const key = `${sessionUid}:${canonicalDualControlBody(body as Record<string, unknown>)}`
  const pending = mintInflight.get(key)
  if (pending) return pending
  const run = bindSecondActorApprovalOnce(body, fetchImpl, stepLabel).finally(() => {
    if (mintInflight.get(key) === run) mintInflight.delete(key)
  })
  mintInflight.set(key, run)
  return run
}

async function bindSecondActorApprovalOnce(body: unknown, fetchImpl?: TicketFetch, stepLabel?: string): Promise<unknown> {
  const before = readLiveSession()
  const sessionUid = before?.uid ?? ""
  if (!body || typeof body !== "object" || !bodyNeedsSecondActor(body, sessionUid)) return body
  await refreshLiveBearerIfStale()
  const current = readLiveSession()
  if (!current?.idToken || !current.uid || !current.firmId || !current.consistent) {
    throw new Error("Sign in before a dual-control step")
  }
  if (current.uid !== before?.uid || current.generation !== before?.generation) {
    throw new Error("The signed-in user changed before second-actor approval")
  }
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || !isMintedDualControlStep(action)) throw new Error("dual-control step is missing an action")
  const target = dualControlTargetId(action, record)
  await assertDualControlLive(
    { sessionToken: current.idToken, firmId: current.firmId, step: action, label: stepLabel },
    fetchImpl
  )
  try {
    const cred = await ensureSecondActor({ step: stepLabel || action, target })
    const after = readLiveSession()
    if (!after?.idToken || after.uid !== current.uid || after.generation !== current.generation) {
      throw new Error("The signed-in user changed before second-actor approval")
    }
    if (cred.uid === after.uid) throw new Error("Second actor must be a different person")
    const identity = rewriteSecondActorIdentity(record, after.uid, cred.uid)
    const opId = crypto.randomUUID()
    const approval = await requestSecondActorTicket(
      { sessionToken: after.idToken, firmId: after.firmId, idToken: cred.idToken, opId, step: action, body: identity },
      fetchImpl
    )
    if (approval.secondUid !== cred.uid) throw new Error("Second actor approval does not match the signed-in approver")
    return rewriteSecondActorBody(record, after.uid, cred.uid, {
      approvalId: approval.approvalId,
      nonce: approval.nonce,
      opId,
    })
  } finally {
    await discardSecondActorAuth()
  }
}
