/** L2.2 Associate Roster collections. Markings live here, not on the matter document. */
export const ASSOCIATE_ROSTER_MARKS = "associate_roster_marks"
export const ASSOCIATE_ROSTER_CHANGES = "associate_roster_changes"

export const ROSTER_ROLES = ["lead", "assisting", "watching"] as const
export type RosterRole = (typeof ROSTER_ROLES)[number]

export const ROSTER_CHANGE_KINDS = ["mark", "unmark", "reassign"] as const
export type RosterChangeKind = (typeof ROSTER_CHANGE_KINDS)[number]

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]"
export const ROSTER_BANNER =
  "Internal associate roster. Download only. Nothing is sent to a court, by SMS, or by WhatsApp. Any legal point is [REQUIRES VERIFICATION]."
