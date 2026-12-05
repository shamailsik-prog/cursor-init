/**
 * Client-safe dual-control binding. The ticket store and the token check live
 * in the server modules. review_closure_attestation is not in this list as a
 * prompt: the designated reviewer acts in their own session. Recording still
 * requires a distinct second actor. A co-signer at review time was not the
 * prior rule (the reviewer id on the attestation is checked against the session).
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

export const PRESERVE_SAME_ACTOR = new Set<DualControlStep>([
  "record_closure_attestation",
  "record_variance_remediation",
  "extend_breach_waiver",
])

export function isDualControlStep(value: string): value is DualControlStep {
  return (DUAL_CONTROL_STEPS as readonly string[]).includes(value)
}

/** Review stays on the signed-in designated reviewer. Every other step can mint a ticket. */
export function isMintedDualControlStep(value: string): value is DualControlStep {
  return isDualControlStep(value) && value !== "review_closure_attestation"
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item !== "")
}

export function namedSecondUid(action: DualControlStep, body: Record<string, unknown>, firstUid: string): string | null {
  if (action === "review_closure_attestation") return null
  if (action === "escalate_closure_dispute_to_panel") {
    const ids = strings(body.panelMemberIds)
    if (ids.length === 0) return null
    return ids.find((id) => id !== firstUid) ?? firstUid
  }
  const field = SECOND_FIELD[action]
  if (!field) return null
  const value = body[field]
  return typeof value === "string" && value !== "" ? value : null
}

export function dualControlTargetId(step: DualControlStep, body: Record<string, unknown>): string {
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = body[key]
      if (typeof value === "string" && value.trim() !== "") return value.trim()
    }
    return ""
  }
  if (step === "record_closure_attestation") return pick("queueId", "packageId", "ownerId")
  if (step === "escalate_closure_dispute_to_panel") return pick("disputeId")
  if (step === "record_variance_remediation") return pick("packageId")
  if (step === "extend_breach_waiver") return pick("waiverId", "packageId")
  if (step === "rebalance_closure_enforcement_queue") return pick("rebalanceId", "ownerId")
  if (step === "set_backup_owner") return pick("packageId")
  return ""
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (!value || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) sorted[key] = sortKeys(record[key])
  return sorted
}

/** Canonical JSON of the filings body. The ticket field is not part of the hash. */
export function canonicalDualControlBody(body: Record<string, unknown>): string {
  const copy = { ...body }
  delete copy.secondActorApproval
  return JSON.stringify(sortKeys(copy))
}

export async function hashDualControlBody(body: Record<string, unknown>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalDualControlBody(body)))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function clearanceRank(value: string): number | null {
  if (!isClassification(value)) return null
  return CLASSIFICATION_RANKS[value]
}

export function bodyNeedsSecondActor(body: unknown, sessionUid: string): boolean {
  if (!body || typeof body !== "object") return false
  const record = body as Record<string, unknown>
  const action = record.action
  if (typeof action !== "string" || !isMintedDualControlStep(action)) return false
  if (action === "escalate_closure_dispute_to_panel") {
    return strings(record.panelMemberIds).filter((id) => id !== sessionUid).length === 0
  }
  const field = SECOND_FIELD[action]
  if (!field) return false
  return record[field] === sessionUid
}

export function rewriteSecondActorIdentity(
  body: Record<string, unknown>,
  sessionUid: string,
  secondUid: string
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...body }
  delete next.secondActorApproval
  const action = body.action
  if (action === "escalate_closure_dispute_to_panel") {
    const rest = strings(body.panelMemberIds).filter((id) => id !== sessionUid && id !== secondUid)
    next.panelMemberIds = [sessionUid, secondUid, ...rest]
    return next
  }
  if (typeof action === "string" && isMintedDualControlStep(action)) {
    const field = SECOND_FIELD[action]
    if (field && next[field] === sessionUid) next[field] = secondUid
  }
  return next
}

export function rewriteSecondActorBody(
  body: Record<string, unknown>,
  sessionUid: string,
  secondUid: string,
  approval: { approvalId: string; nonce: string; opId: string }
): Record<string, unknown> {
  return { ...rewriteSecondActorIdentity(body, sessionUid, secondUid), secondActorApproval: approval }
}
