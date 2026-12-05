/**
 * Dual-control approval for one operation. The second actor's ID token is
 * verified on its own, then exchanged for a single-use ticket bound to the
 * op, the step, the target record, and a hash of the filings body. The
 * filings call carries the ticket, not the raw token.
 *
 * review_closure_attestation is not minted. The designated reviewer acts in
 * their own session. Recording still requires a distinct second actor.
 */
import "server-only"
import {
  DUAL_CONTROL_MIN_CLEARANCE,
  DUAL_CONTROL_ROLE,
  PRESERVE_SAME_ACTOR,
  SECOND_ACTOR_APPROVAL_TTL_MS,
  clearanceRank,
  dualControlTargetId,
  hashDualControlBody,
  isMintedDualControlStep,
  namedSecondUid,
  type DualControlStep,
} from "@/platform/auth/secondActorBinding"
import { CLASSIFICATION_RANKS } from "@/platform/p1/types"
import type { SecondActorTicketStore } from "@/platform/auth/secondActorTickets"

export {
  SECOND_ACTOR_APPROVAL_TTL_MS,
  bodyNeedsSecondActor,
  dualControlTargetId,
  hashDualControlBody,
  isDualControlStep,
  rewriteSecondActorBody,
} from "@/platform/auth/secondActorBinding"

export type VerifiedSecondActor = {
  uid: string
  role?: string
  clearanceLevel?: string
  firmId?: string
}

export type SecondActorUser = {
  id: string
  firmId: string
  role: string
  clearanceLevel: string
  active?: boolean
}

let override: SecondActorTicketStore | null = null

export function setSecondActorTicketStoreForTests(store: SecondActorTicketStore | null): void {
  override = store
}

export async function resetSecondActorApprovalsForTests(): Promise<void> {
  const { createMemoryTicketStore } = await import("@/platform/auth/secondActorTickets")
  override = createMemoryTicketStore()
}

async function openStore(explicit?: SecondActorTicketStore): Promise<SecondActorTicketStore> {
  if (explicit) return explicit
  if (override) return override
  const { openSecondActorTicketStore } = await import("@/platform/persistence/adminFirestore")
  return openSecondActorTicketStore()
}

export type MintResult =
  | {
      ok: true
      approval: {
        approvalId: string
        nonce: string
        opId: string
        expiresAt: number
        secondUid: string
        targetId: string
        bodyHash: string
      }
    }
  | { ok: false; status: number; code: string; error: string }

function fail(status: number, code: string, error: string): MintResult {
  return { ok: false, status, code, error }
}

export async function mintSecondActorApproval(input: {
  firstUid: string
  firstFirmId: string
  idToken: string
  opId: string
  step: string
  body: Record<string, unknown>
  now?: number
  store?: SecondActorTicketStore
  verify: (token: string) => Promise<VerifiedSecondActor>
  loadUser: (uid: string) => Promise<SecondActorUser | null>
}): Promise<MintResult> {
  const now = input.now ?? Date.now()
  if (!input.opId.trim() || !isMintedDualControlStep(input.step)) {
    return fail(400, "second_actor_step", "step is not dual-control")
  }
  if (input.body.action !== input.step) return fail(400, "second_actor_step", "step does not match the body")
  const targetId = dualControlTargetId(input.step, input.body)
  if (!targetId) return fail(400, "second_actor_target", "dual-control step has no target record")
  if (!input.idToken.trim()) return fail(401, "second_actor_token", "second actor token was rejected")
  let decoded: VerifiedSecondActor
  try {
    decoded = await input.verify(input.idToken)
  } catch {
    return fail(401, "second_actor_token", "second actor token was rejected")
  }
  if (!decoded || typeof decoded.uid !== "string" || decoded.uid === "") {
    return fail(401, "second_actor_token", "second actor token was rejected")
  }
  if (decoded.uid === input.firstUid) {
    return fail(403, "same_actor", "second actor must differ from the signed-in actor")
  }
  const user = await input.loadUser(decoded.uid)
  if (!user) return fail(403, "second_actor_unknown", "second actor is not a user")
  if (user.active !== true) return fail(403, "second_actor_inactive", "second actor is not active")
  if (user.firmId !== input.firstFirmId) return fail(403, "second_actor_firm", "second actor is in another firm")
  if ((decoded.firmId && decoded.firmId !== user.firmId) || (decoded.role && decoded.role !== user.role)) {
    return fail(403, "second_actor_claims", "second actor claims do not match the user record")
  }
  if (user.role !== DUAL_CONTROL_ROLE) return fail(403, "second_actor_role", "second actor must be a partner")
  const recordRank = clearanceRank(user.clearanceLevel)
  if (recordRank === null) return fail(403, "second_actor_clearance", "second actor clearance is not allowed")
  let effective = recordRank
  if (decoded.clearanceLevel) {
    const claimRank = clearanceRank(decoded.clearanceLevel)
    if (claimRank === null) return fail(403, "second_actor_claims", "second actor claims do not match the user record")
    effective = Math.min(recordRank, claimRank)
  }
  if (effective < CLASSIFICATION_RANKS[DUAL_CONTROL_MIN_CLEARANCE]) {
    return fail(403, "second_actor_clearance", "second actor clearance is not allowed")
  }
  const bodyHash = await hashDualControlBody(input.body)
  let store: SecondActorTicketStore
  try {
    store = await openStore(input.store)
  } catch {
    return fail(503, "second_actor_store_unavailable", "second actor approval store is unavailable")
  }
  const approvalId = crypto.randomUUID()
  const nonce = crypto.randomUUID()
  const expiresAt = now + SECOND_ACTOR_APPROVAL_TTL_MS
  let issued: { ok: true } | { ok: false; code: "second_actor_rate_limited" }
  try {
    issued = await store.issue(
      {
        approvalId,
        nonce,
        opId: input.opId,
        step: input.step,
        firstUid: input.firstUid,
        secondUid: decoded.uid,
        firmId: input.firstFirmId,
        targetId,
        bodyHash,
        expiresAt,
        used: false,
      },
      now
    )
  } catch {
    return fail(503, "second_actor_store_unavailable", "second actor approval store is unavailable")
  }
  if (!issued.ok) return fail(429, issued.code, "second actor approval rate limit reached")
  return { ok: true, approval: { approvalId, nonce, opId: input.opId, expiresAt, secondUid: decoded.uid, targetId, bodyHash } }
}

export type ConsumeResult = { ok: true } | { ok: false; code: string; error: string }

const CONSUME_ERROR: Record<string, string> = {
  second_actor_unbound: "second actor approval is not bound",
  second_actor_replayed: "second actor approval was already used",
  second_actor_expired: "second actor approval has expired",
  second_actor_mismatch: "second actor approval does not match this operation",
}

export async function consumeSecondActorApproval(input: {
  approvalId: string
  nonce: string
  opId: string
  step: string
  firstUid: string
  secondUid: string
  firmId: string
  targetId: string
  bodyHash: string
  now?: number
  store?: SecondActorTicketStore
}): Promise<ConsumeResult> {
  if (!isMintedDualControlStep(input.step)) {
    return { ok: false, code: "second_actor_mismatch", error: CONSUME_ERROR.second_actor_mismatch }
  }
  let store: SecondActorTicketStore
  try {
    store = await openStore(input.store)
  } catch {
    return { ok: false, code: "second_actor_store_unavailable", error: "second actor approval store is unavailable" }
  }
  const result = await store.consume({
    approvalId: input.approvalId,
    nonce: input.nonce,
    opId: input.opId,
    step: input.step,
    firstUid: input.firstUid,
    secondUid: input.secondUid,
    firmId: input.firmId,
    targetId: input.targetId,
    bodyHash: input.bodyHash,
    now: input.now ?? Date.now(),
  })
  if (result.ok) return { ok: true }
  return { ok: false, code: result.code, error: CONSUME_ERROR[result.code] ?? "second actor approval was refused" }
}

export type DualControlSession = { mode: string; userId: string; firmId: string }
export type DualControlRefusal = { status: number; code: string; error: string }

const bound = new WeakMap<object, string>()

export async function refuseDualControl(
  session: DualControlSession | null,
  body: unknown
): Promise<DualControlRefusal | null> {
  if (!session || session.mode !== "firebase") return null
  if (!body || typeof body !== "object") return null
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || action === "review_closure_attestation") return null
  if (!isMintedDualControlStep(action)) return null
  const secondUid = namedSecondUid(action, record, session.userId)
  if (secondUid === null) {
    if (action === "escalate_closure_dispute_to_panel") {
      return { status: 403, code: "second_actor_required", error: "a distinct second actor is required" }
    }
    return null
  }
  if (secondUid === session.userId) {
    if (PRESERVE_SAME_ACTOR.has(action)) return null
    return { status: 403, code: "same_actor", error: "second actor must differ from the signed-in actor" }
  }
  const approval = record.secondActorApproval
  if (!approval || typeof approval !== "object") {
    return { status: 403, code: "second_actor_unbound", error: "second actor approval is required" }
  }
  const ticket = approval as Record<string, unknown>
  const result = await consumeSecondActorApproval({
    approvalId: typeof ticket.approvalId === "string" ? ticket.approvalId : "",
    nonce: typeof ticket.nonce === "string" ? ticket.nonce : "",
    opId: typeof ticket.opId === "string" ? ticket.opId : "",
    step: action,
    firstUid: session.userId,
    secondUid,
    firmId: session.firmId,
    targetId: dualControlTargetId(action, record),
    bodyHash: await hashDualControlBody(record),
  })
  if (!result.ok) return { status: result.code === "second_actor_store_unavailable" ? 503 : 403, code: result.code, error: result.error }
  bound.set(body, secondUid)
  return null
}

export function dualControlSecondUid(body: object): string | null {
  return bound.get(body) ?? null
}

export type { DualControlStep }
