import { classificationRank, isClassification } from "@/platform/p1/types"

/**
 * E2E-AUTH-001. One decision for the five collections whose client rules and server
 * guards must agree: a privileged-restricted row needs that clearance, routing_queue
 * is member-only for clerk/partner/associate, and membership create is a cleared partner
 * who is already a member. Follow-ups, the intimation register and the routing queue
 * stay server-written.
 */
export const RESTRICTED_COLLECTIONS = [
  "propositions",
  "follow_ups",
  "intimation_register",
  "matter_members",
  "routing_queue",
] as const

export type RestrictedCollection = (typeof RESTRICTED_COLLECTIONS)[number]
export type RestrictedOp = "read" | "create"

const READ_ROLES: Record<RestrictedCollection, readonly string[]> = {
  propositions: ["partner", "associate", "clerk", "intern"],
  follow_ups: ["partner", "associate", "clerk", "intern"],
  intimation_register: ["partner", "associate"],
  matter_members: ["partner", "associate", "clerk", "intern"],
  routing_queue: ["partner", "associate", "clerk"],
}

const CREATE_ROLES: Record<RestrictedCollection, readonly string[]> = {
  propositions: ["partner", "associate"],
  follow_ups: [],
  intimation_register: [],
  matter_members: ["partner"],
  routing_queue: [],
}

export type RestrictedReason = "ok" | "role" | "not-member" | "clearance" | "server-only"

export type RestrictedDecision = {
  allow: boolean
  reason: RestrictedReason
}

export function decideRestrictedRow(input: {
  collection: RestrictedCollection
  op: RestrictedOp
  role: string
  clearanceLevel: string
  member: boolean
  classification?: string | null
}): RestrictedDecision {
  if (input.op === "create" && CREATE_ROLES[input.collection].length === 0) {
    return { allow: false, reason: "server-only" }
  }
  // Accounts reads the intimation register firm-wide (no membership) and still needs the row's clearance.
  if (input.collection === "intimation_register" && input.op === "read" && input.role === "accounts") {
    return clearanceOf(input.clearanceLevel, input.classification, false)
  }
  const roles = input.op === "read" ? READ_ROLES[input.collection] : CREATE_ROLES[input.collection]
  if (!roles.includes(input.role)) return { allow: false, reason: "role" }
  if (!input.member) return { allow: false, reason: "not-member" }
  const allowMissing = input.collection === "matter_members" && input.op === "read"
  return clearanceOf(input.clearanceLevel, input.classification, allowMissing)
}

function clearanceOf(
  clearanceLevel: string,
  classification: string | null | undefined,
  allowMissing: boolean
): RestrictedDecision {
  if (classification === undefined || classification === null || classification === "") {
    return allowMissing ? { allow: true, reason: "ok" } : { allow: false, reason: "clearance" }
  }
  if (!isClassification(clearanceLevel) || !isClassification(classification)) {
    return { allow: false, reason: "clearance" }
  }
  if (classificationRank(clearanceLevel) < classificationRank(classification)) {
    return { allow: false, reason: "clearance" }
  }
  return { allow: true, reason: "ok" }
}

/**
 * Court-ops queue. The matter gate has already run. An unlabeled legacy follow-up stays
 * visible. A stored label above the caller is hidden, including privileged-restricted
 * from an internal or privileged member.
 */
export function labeledFollowUpVisible(
  clearanceLevel: string,
  classification: string | null | undefined
): boolean {
  if (classification === undefined || classification === null || classification === "") return true
  return clearanceOf(clearanceLevel, classification, false).allow
}
