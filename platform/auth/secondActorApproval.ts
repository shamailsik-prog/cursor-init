/**
 * Dual-control approval for one operation. The second actor's ID token is
 * verified on its own, then exchanged for a single-use ticket bound to the
 * op id, the step, and a nonce. The filings call carries the ticket, not the
 * raw token. The same token may mint a ticket for a different op.
 */
import { CLASSIFICATION_RANKS, isClassification, type Classification } from "@/platform/p1/types"

export const SECOND_ACTOR_APPROVAL_TTL_MS = 120_000
export const DUAL_CONTROL_MIN_CLEARANCE: Classification = "internal"
export const DUAL_CONTROL_ROLE = "partner"

export const DUAL_CONTROL_STEPS = [
  "record_closure_attestation",
  "review_closure_attestation",
  "escalate_closure_dispute_to_panel",
  "record_variance_remediation",
  "extend_breach_waiver",
  "rebalance_closure_enforcement_queue",
  "set_backup_owner",
] as const

export type DualControlStep = (typeof DUAL_CONTROL_STEPS)[number]

const SECOND_FIELD: Partial<Record<DualControlStep, string>> = {
  record_closure_attestation: "secondReviewerId",
  record_variance_remediation: "secondApproverId",
  extend_breach_waiver: "secondApproverId",
  rebalance_closure_enforcement_queue: "recommendedOwnerId",
  set_backup_owner: "backupOwnerId",
}

const PRESERVE_SAME_ACTOR = new Set<DualControlStep>([
  "record_closure_attestation",
  "record_variance_remediation",
  "extend_breach_waiver",
])

export function isDualControlStep(value: string): value is DualControlStep {
  return (DUAL_CONTROL_STEPS as readonly string[]).includes(value)
}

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

type Ticket = {
  approvalId: string
  nonce: string
  opId: string
  step: DualControlStep
  firstUid: string
  secondUid: string
  firmId: string
  expiresAt: number
  used: boolean
}

type TicketStore = Map<string, Ticket>

const ticketStoreKey = Symbol.for("sikander.secondActorApprovals")

function ticketStore(): TicketStore {
  const host = globalThis as typeof globalThis & { [ticketStoreKey]?: TicketStore }
  const existing = host[ticketStoreKey]
  if (existing) return existing
  const created: TicketStore = new Map()
  host[ticketStoreKey] = created
  return created
}

const bound = new WeakMap<object, string>()

export function resetSecondActorApprovalsForTests(): void {
  ticketStore().clear()
}

export type MintResult =
  | {
      ok: true
      approval: { approvalId: string; nonce: string; opId: string; expiresAt: number; secondUid: string }
    }
  | { ok: false; status: number; code: string; error: string }

function fail(status: number, code: string, error: string): MintResult {
  return { ok: false, status, code, error }
}

function clearanceRank(value: string): number | null {
  if (!isClassification(value)) return null
  return CLASSIFICATION_RANKS[value]
}

export async function mintSecondActorApproval(input: {
  firstUid: string
  firstFirmId: string
  idToken: string
  opId: string
  step: string
  now?: number
  verify: (token: string) => Promise<VerifiedSecondActor>
  loadUser: (uid: string) => Promise<SecondActorUser | null>
}): Promise<MintResult> {
  const now = input.now ?? Date.now()
  if (!input.opId.trim() || !isDualControlStep(input.step)) {
    return fail(400, "second_actor_step", "step is not dual-control")
  }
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
  if (
    (decoded.firmId && decoded.firmId !== user.firmId) ||
    (decoded.role && decoded.role !== user.role)
  ) {
    return fail(403, "second_actor_claims", "second actor claims do not match the user record")
  }
  if (user.role !== DUAL_CONTROL_ROLE) return fail(403, "second_actor_role", "second actor must be a partner")
  const recordRank = clearanceRank(user.clearanceLevel)
  if (recordRank === null) return fail(403, "second_actor_clearance", "second actor clearance is not allowed")
  let effective = recordRank
  if (decoded.clearanceLevel) {
    const claimRank = clearanceRank(decoded.clearanceLevel)
    if (claimRank === null) {
      return fail(403, "second_actor_claims", "second actor claims do not match the user record")
    }
    effective = Math.min(recordRank, claimRank)
  }
  if (effective < CLASSIFICATION_RANKS[DUAL_CONTROL_MIN_CLEARANCE]) {
    return fail(403, "second_actor_clearance", "second actor clearance is not allowed")
  }
  const tickets = ticketStore()
  for (const [id, ticket] of tickets) {
    if (ticket.expiresAt <= now) tickets.delete(id)
  }
  const approvalId = crypto.randomUUID()
  const nonce = crypto.randomUUID()
  const expiresAt = now + SECOND_ACTOR_APPROVAL_TTL_MS
  tickets.set(approvalId, {
    approvalId,
    nonce,
    opId: input.opId,
    step: input.step,
    firstUid: input.firstUid,
    secondUid: decoded.uid,
    firmId: input.firstFirmId,
    expiresAt,
    used: false,
  })
  return {
    ok: true,
    approval: { approvalId, nonce, opId: input.opId, expiresAt, secondUid: decoded.uid },
  }
}

export type ConsumeResult = { ok: true } | { ok: false; code: string; error: string }

export function consumeSecondActorApproval(input: {
  approvalId: string
  nonce: string
  opId: string
  step: string
  firstUid: string
  secondUid: string
  firmId: string
  now?: number
}): ConsumeResult {
  const now = input.now ?? Date.now()
  const ticket = ticketStore().get(input.approvalId)
  if (!ticket) return { ok: false, code: "second_actor_unbound", error: "second actor approval is not bound" }
  if (ticket.used) return { ok: false, code: "second_actor_replayed", error: "second actor approval was already used" }
  if (ticket.expiresAt <= now) return { ok: false, code: "second_actor_expired", error: "second actor approval has expired" }
  const matches =
    ticket.nonce === input.nonce &&
    ticket.opId === input.opId &&
    ticket.step === input.step &&
    ticket.firstUid === input.firstUid &&
    ticket.secondUid === input.secondUid &&
    ticket.firmId === input.firmId
  if (!matches) {
    return { ok: false, code: "second_actor_mismatch", error: "second actor approval does not match this operation" }
  }
  ticket.used = true
  return { ok: true }
}

export type DualControlSession = { mode: string; userId: string; firmId: string }
export type DualControlRefusal = { status: number; code: string; error: string }

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item !== "")
}

export function namedSecondUid(action: DualControlStep, body: Record<string, unknown>, firstUid: string): string | null {
  if (action === "escalate_closure_dispute_to_panel") {
    const ids = strings(body.panelMemberIds)
    if (ids.length === 0) return null
    return ids.find((id) => id !== firstUid) ?? firstUid
  }
  if (action === "review_closure_attestation") {
    return typeof body.secondReviewerId === "string" && body.secondReviewerId !== "" ? body.secondReviewerId : null
  }
  const field = SECOND_FIELD[action]
  if (!field) return null
  const value = body[field]
  return typeof value === "string" && value !== "" ? value : null
}

export function refuseDualControl(session: DualControlSession | null, body: unknown): DualControlRefusal | null {
  if (!session || session.mode !== "firebase") return null
  if (!body || typeof body !== "object") return null
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || !isDualControlStep(action)) return null
  const secondUid = namedSecondUid(action, record, session.userId)
  if (secondUid === null) {
    if (action === "review_closure_attestation" || action === "escalate_closure_dispute_to_panel") {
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
  const result = consumeSecondActorApproval({
    approvalId: typeof ticket.approvalId === "string" ? ticket.approvalId : "",
    nonce: typeof ticket.nonce === "string" ? ticket.nonce : "",
    opId: typeof ticket.opId === "string" ? ticket.opId : "",
    step: action,
    firstUid: session.userId,
    secondUid,
    firmId: session.firmId,
  })
  if (!result.ok) return { status: 403, code: result.code, error: result.error }
  bound.set(body, secondUid)
  return null
}

export function dualControlSecondUid(body: object): string | null {
  return bound.get(body) ?? null
}

export function bodyNeedsSecondActor(body: unknown, sessionUid: string): boolean {
  if (!body || typeof body !== "object") return false
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || !isDualControlStep(action)) return false
  if (action === "review_closure_attestation") return true
  if (action === "escalate_closure_dispute_to_panel") {
    const others = strings(record.panelMemberIds).filter((id) => id !== sessionUid)
    return others.length === 0
  }
  const field = SECOND_FIELD[action]
  if (!field) return false
  return record[field] === sessionUid
}

export function rewriteSecondActorBody(
  body: Record<string, unknown>,
  sessionUid: string,
  secondUid: string,
  approval: { approvalId: string; nonce: string; opId: string }
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...body, secondActorApproval: approval }
  const action = body.action
  if (action === "review_closure_attestation") {
    next.secondReviewerId = secondUid
    return next
  }
  if (action === "escalate_closure_dispute_to_panel") {
    const rest = strings(body.panelMemberIds).filter((id) => id !== sessionUid && id !== secondUid)
    next.panelMemberIds = [sessionUid, secondUid, ...rest]
    return next
  }
  if (typeof action === "string" && isDualControlStep(action)) {
    const field = SECOND_FIELD[action]
    if (field && next[field] === sessionUid) next[field] = secondUid
  }
  return next
}
