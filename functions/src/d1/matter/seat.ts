import { clearanceCovers, type Classification } from "@/platform/p1/types"

const STAFF_ROLES: ReadonlySet<string> = new Set(["partner", "associate", "clerk", "intern"])

export type SeatUser = {
  firmId?: unknown
  active?: unknown
  role?: unknown
  clearanceLevel?: unknown
}

/**
 * Why openMatter refuses one listed member, or null when that member may be seated.
 * invalid_member is the staff/firm/active check. assignee_clearance is the matter label.
 * A missing or unknown clearanceLevel is assignee_clearance, not a thrown rank error.
 */
export function seatMemberRefusal(
  user: SeatUser | undefined,
  firmId: string,
  matterClassification: Classification
): "invalid_member" | "assignee_clearance" | null {
  if (
    !user ||
    user.firmId !== firmId ||
    user.active !== true ||
    typeof user.role !== "string" ||
    !STAFF_ROLES.has(user.role)
  ) {
    return "invalid_member"
  }
  if (!clearanceCovers(user.clearanceLevel, matterClassification)) return "assignee_clearance"
  return null
}
