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
import { primeFirmUsers } from "@/platform/d1/primeFirmUsers"
import { CLASSIFICATION_RANKS } from "@/platform/p1/types"
import type { SecondActorTicketStore } from "@/platform/auth/secondActorTickets"
import { isFilingEscalationClosureEnforcementRebalanceStatus } from "@/platform/persistence/filingEscalationClosureExceptionAdjudication"
import type { FirmBoundSpineRepositories } from "@/platform/persistence/firmBoundRepositories"
import { isFilingEscalationVarianceRemediationDecision } from "@/platform/persistence/filingEscalationRemediationLedger"
import { syncFirmMembers } from "@/platform/persistence/memberSync"
import type { SpineRepositories } from "@/platform/persistence/spineRepositories"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import type { SpineStore } from "@/platform/spine/store"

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
  | { ok: false; status: number; code: string; error: string; secondUid?: string }

function fail(status: number, code: string, error: string, secondUid = ""): MintResult {
  return secondUid ? { ok: false, status, code, error, secondUid } : { ok: false, status, code, error }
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
  const denied = (status: number, code: string, error: string) => fail(status, code, error, decoded.uid)
  if (decoded.uid === input.firstUid) {
    return denied(403, "same_actor", "second actor must differ from the signed-in actor")
  }
  const user = await input.loadUser(decoded.uid)
  if (!user) return denied(403, "second_actor_unknown", "second actor is not a user")
  if (user.active !== true) return denied(403, "second_actor_inactive", "second actor is not active")
  if (user.firmId !== input.firstFirmId) return denied(403, "second_actor_firm", "second actor is in another firm")
  if ((decoded.firmId && decoded.firmId !== user.firmId) || (decoded.role && decoded.role !== user.role)) {
    return denied(403, "second_actor_claims", "second actor claims do not match the user record")
  }
  if (user.role !== DUAL_CONTROL_ROLE) return denied(403, "second_actor_role", "second actor must be a partner")
  const recordRank = clearanceRank(user.clearanceLevel)
  if (recordRank === null) return denied(403, "second_actor_clearance", "second actor clearance is not allowed")
  let effective = recordRank
  if (decoded.clearanceLevel) {
    const claimRank = clearanceRank(decoded.clearanceLevel)
    if (claimRank === null) return denied(403, "second_actor_claims", "second actor claims do not match the user record")
    effective = Math.min(recordRank, claimRank)
  }
  if (effective < CLASSIFICATION_RANKS[DUAL_CONTROL_MIN_CLEARANCE]) {
    return denied(403, "second_actor_clearance", "second actor clearance is not allowed")
  }
  const bodyHash = await hashDualControlBody(input.body)
  let store: SecondActorTicketStore
  try {
    store = await openStore(input.store)
  } catch {
    return denied(503, "second_actor_store_unavailable", "second actor approval store is unavailable")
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
    return denied(503, "second_actor_store_unavailable", "second actor approval store is unavailable")
  }
  if (!issued.ok) return denied(429, issued.code, "second actor approval rate limit reached")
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
  if (typeof input.nonce !== "string" || input.nonce === "") {
    return { ok: false, code: "second_actor_mismatch", error: CONSUME_ERROR.second_actor_mismatch }
  }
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
  const nonce = typeof ticket.nonce === "string" ? ticket.nonce : ""
  if (nonce === "") {
    return { status: 403, code: "second_actor_mismatch", error: CONSUME_ERROR.second_actor_mismatch }
  }
  const result = await consumeSecondActorApproval({
    approvalId: typeof ticket.approvalId === "string" ? ticket.approvalId : "",
    nonce,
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

function text(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === "string" ? value.trim() : ""
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item !== "")
}

function noteDenial(session: DualControlSession, step: string, code: string, claimedUid: string): void {
  if (!claimedUid) return
  getRuntimeStore().audit.push({
    action: "second_actor_ticket",
    actorId: session.userId,
    target: step,
    classification: "internal",
    firmId: session.firmId,
    reason: `denied:${step}:${code}`,
    claimedSecondActorUid: claimedUid,
  })
}

function refusal(status: number, code: string, error: string): DualControlRefusal {
  return { status, code, error }
}

/** A 400 or 404 the filings handler would return after a successful consume. */
async function invalidBeforeConsume(
  action: string,
  record: Record<string, unknown>,
  store: SpineStore,
  repos: FirmBoundSpineRepositories,
  secondUid: string
): Promise<DualControlRefusal | null> {
  const actorId = text(record, "actorId")
  const packageId = text(record, "packageId")
  const unknownActor = () => refusal(404, "second_actor_unknown", "unknown actor")
  const actorMissing = () => !actorId || !store.users.get(actorId)
  const packageMissing = async () => {
    if (!packageId) return true
    return !(store.filingPackages.get(packageId) ?? (await repos.filings.get(packageId)))
  }
  if (action === "set_backup_owner") {
    if (!actorId || !packageId || !text(record, "backupOwnerId")) {
      return refusal(400, "second_actor_target", "actorId, packageId, and backupOwnerId are required")
    }
    if (actorMissing()) return unknownActor()
    if (!store.users.get(secondUid)) return refusal(404, "second_actor_unknown", "unknown backup owner")
    if (await packageMissing()) return refusal(404, "second_actor_target", "unknown filing package")
    return null
  }
  if (action === "record_variance_remediation") {
    const decision = typeof record.decision === "string" ? record.decision : null
    if (
      !actorId ||
      !packageId ||
      !text(record, "justification") ||
      !isFilingEscalationVarianceRemediationDecision(decision) ||
      record.expiresInHours === undefined
    ) {
      return refusal(400, "second_actor_target", "actorId, packageId, decision, justification, and expiresInHours are required")
    }
    const hours = Number(record.expiresInHours)
    if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
      return refusal(400, "second_actor_target", "expiresInHours must be between 1 and 168")
    }
    if (actorMissing()) return unknownActor()
    if (await packageMissing()) return refusal(404, "second_actor_target", "unknown filing package")
    if (!store.users.get(secondUid)) return refusal(404, "second_actor_unknown", "unknown second approver")
    return null
  }
  if (action === "extend_breach_waiver") {
    if (!actorId || !packageId || record.extendHours === undefined) {
      return refusal(400, "second_actor_target", "actorId, packageId, and extendHours are required")
    }
    const hours = Number(record.extendHours)
    if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
      return refusal(400, "second_actor_target", "extendHours must be between 1 and 168")
    }
    if (actorMissing()) return unknownActor()
    if (await packageMissing()) return refusal(404, "second_actor_target", "unknown filing package")
    const waivers = await repos.filingEscalationBreachWaivers.listByPackageId(packageId)
    const waiverId = text(record, "waiverId")
    const now = Date.now()
    const target = waiverId
      ? waivers.find((row) => row.id === waiverId)
      : [...waivers].filter((row) => row.status === "active" && row.expiresAt > now).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (!target || target.status !== "active" || target.expiresAt <= now) {
      return refusal(404, "second_actor_target", "no matching active waiver found for extension")
    }
    if (!store.users.get(secondUid)) return refusal(404, "second_actor_unknown", "unknown second approver")
    return null
  }
  if (action === "escalate_closure_dispute_to_panel") {
    const disputeId = text(record, "disputeId")
    const panel = idList(record.panelMemberIds)
    if (!actorId || !disputeId || panel.length === 0) {
      return refusal(400, "second_actor_target", "actorId, disputeId, and panelMemberIds are required")
    }
    if (actorMissing()) return unknownActor()
    const actor = store.users.get(actorId)
    const dispute = await repos.filingEscalationClosureAttestationDisputes.get(disputeId)
    if (!dispute) return refusal(404, "second_actor_target", "closure attestation dispute not found")
    if (
      panel.some((candidate) => {
        const member = store.users.get(candidate)
        return !member || !actor || member.firmId !== actor.firmId || member.role !== "partner"
      })
    ) {
      return refusal(422, "second_actor_unknown", "panelMemberIds must be partner users from same firm")
    }
    const queue = await repos.filingEscalationClosureFollowupQueues.get(dispute.queueId)
    if (!queue) return refusal(404, "second_actor_target", "linked closure follow-up queue not found")
    return null
  }
  if (action === "record_closure_attestation") {
    const queueId = text(record, "queueId")
    if (!actorId || !text(record, "evidenceNote") || (!queueId && !text(record, "ownerId"))) {
      return refusal(400, "second_actor_target", "actorId, evidenceNote, and queueId or ownerId are required")
    }
    if (actorMissing()) return unknownActor()
    const actor = store.users.get(actorId)
    const reviewer = store.users.get(secondUid)
    if (!reviewer || !actor || reviewer.firmId !== actor.firmId || reviewer.role !== "partner") {
      return refusal(422, "second_actor_unknown", "secondReviewerId must reference a partner in actor firm")
    }
    if (queueId) {
      const queue = await repos.filingEscalationClosureFollowupQueues.get(queueId)
      if (!queue) return refusal(404, "second_actor_target", "closure follow-up queue row not found")
    }
    return null
  }
  if (action === "rebalance_closure_enforcement_queue") {
    const rebalanceId = text(record, "rebalanceId")
    const queueId = text(record, "queueId")
    if (!actorId || !text(record, "status") || (!rebalanceId && !queueId && !text(record, "ownerId"))) {
      return refusal(400, "second_actor_target", "actorId, status, and rebalanceId or queueId/ownerId are required")
    }
    if (!isFilingEscalationClosureEnforcementRebalanceStatus(text(record, "status"))) {
      return refusal(400, "second_actor_target", "status must be a valid closure enforcement rebalance status")
    }
    if (actorMissing()) return unknownActor()
    const actor = store.users.get(actorId)
    const recommended = store.users.get(secondUid)
    if (!recommended || !actor || recommended.firmId !== actor.firmId || recommended.role !== "partner") {
      return refusal(422, "second_actor_unknown", "recommendedOwnerId must be a partner in the same firm")
    }
    if (rebalanceId && !(await repos.filingEscalationClosureEnforcementRebalance.get(rebalanceId))) {
      return refusal(404, "second_actor_target", "closure enforcement rebalance row not found")
    }
    if (queueId) {
      const queue = await repos.filingEscalationClosureFollowupQueues.get(queueId)
      if (!queue) return refusal(404, "second_actor_target", "closure follow-up queue row not found")
    }
    return null
  }
  return null
}

/**
 * Loads the named actor and second actor, then refuses a 400 or 404 before the
 * ticket is consumed. A later retry of the same ticket can still succeed.
 */
export async function guardDualControl(
  session: DualControlSession | null,
  body: unknown,
  store: SpineStore,
  spine: SpineRepositories,
  repos: FirmBoundSpineRepositories
): Promise<DualControlRefusal | null> {
  if (!session || session.mode !== "firebase" || !body || typeof body !== "object") {
    return refuseDualControl(session, body)
  }
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || !isMintedDualControlStep(action)) {
    return refuseDualControl(session, body)
  }
  const secondUid = namedSecondUid(action, record, session.userId)
  if (secondUid === null || secondUid === session.userId) {
    const early = await refuseDualControl(session, body)
    if (early && secondUid) noteDenial(session, action, early.code, secondUid)
    return early
  }
  const approval = record.secondActorApproval
  if (!approval || typeof approval !== "object") {
    const missing = await refuseDualControl(session, body)
    if (missing) noteDenial(session, action, missing.code, secondUid)
    return missing
  }
  const actorId = text(record, "actorId")
  const panel = action === "escalate_closure_dispute_to_panel" ? idList(record.panelMemberIds) : []
  try {
    await primeFirmUsers(store, spine, session.firmId, [actorId, secondUid, ...panel])
    await syncFirmMembers(store, repos, session.firmId)
  } catch {
    const unavailable = refusal(503, "second_actor_store_unavailable", "second actor approval store is unavailable")
    noteDenial(session, action, unavailable.code, secondUid)
    return unavailable
  }
  const invalid = await invalidBeforeConsume(action, record, store, repos, secondUid)
  if (invalid) {
    noteDenial(session, action, invalid.code, secondUid)
    return invalid
  }
  const consumed = await refuseDualControl(session, body)
  if (consumed) noteDenial(session, action, consumed.code, secondUid)
  return consumed
}

export type { DualControlStep }
