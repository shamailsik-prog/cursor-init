import type { Classification } from "@/platform/p1/types"
import type { Role } from "../../p5/auth"

/** L4.8 Command Dashboard. Read-only. Asia/Karachi. No new storage. */
export const DASHBOARD_TIMEZONE = "Asia/Karachi" as const
export const DASHBOARD_ROLES = ["partner", "associate", "clerk"] as const
export type DashboardRole = (typeof DASHBOARD_ROLES)[number]

export const SCAN_CAP = 80
export const PAGE_LIMIT = 20
export const OPEN_FOLLOW_UP_STATUSES = ["open", "pending"] as const
export const AWAITING_DRAFT_STATUS = "draft" as const
export const STYLE_SCOPES = ["firm", "partner"] as const
export const STYLE_STATUSES = ["draft", "approved"] as const
export const KNOWLEDGE_SCOPES = ["firm", "matter"] as const
export const NON_DRAFT_SOURCE_KINDS = ["paste", "docx"] as const
export const SOURCE_KINDS = ["paste", "docx", "draft"] as const
export const LEARNING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export const REQUIRES_VERIFICATION = "[REQUIRES VERIFICATION]" as const

export function isDashboardRole(role: Role): role is DashboardRole {
  return (DASHBOARD_ROLES as readonly string[]).includes(role)
}

export type PanelUnavailable = { available: false }
export type PanelOk<T> = { available: true } & T
export type Panel<T> = PanelOk<T> | PanelUnavailable

export type DashboardNotice = {
  notificationId: string
  kind: string
  priority: string
  title: string
  matterId: string | null
  sourceId: string
  classification: Classification
  occurredAt: string | null
}

export type OutstandingFollowUp = {
  followUpId: string
  matterId: string
  kind: string
  status: string
  dueOn: string | null
  classification: Classification
}

export type OutstandingDraft = {
  draftId: string
  matterId: string
  title: string
  status: string
  currentVersion: number
  classification: Classification
}

export type AppearanceRow = {
  appearanceId: string
  matterId: string
  court: string
  bench: string
  dayKey: string
  scheduledAt: string | null
  briefHolderId: string
  briefHolderInitials: string
  classification: Classification
  own: boolean
}

export type CountAge = {
  count: number
  oldestCreatedAt: string | null
  newestCreatedAt: string | null
  last7Days: number
  truncated: boolean
}

export type LearningStats = {
  styleProfiles: CountAge
  knowledgeSources: CountAge
  note: string
}

export type QuickAction = { id: string; href: string; label: string }

export type NoticesPanel = { items: DashboardNotice[]; truncated: boolean }
export type OutstandingPanel = {
  followUps: OutstandingFollowUp[]
  drafts: OutstandingDraft[]
  truncated: boolean
}
export type AppearancesPanel = { items: AppearanceRow[]; truncated: boolean; dayKey: string }
export type RosterPanel = { items: AppearanceRow[]; truncated: boolean; dayKey: string }

export type DashboardView = {
  timezone: typeof DASHBOARD_TIMEZONE
  role: DashboardRole
  dayKey: string
  tomorrowKey: string
  notices: Panel<NoticesPanel>
  outstanding: Panel<OutstandingPanel>
  today: Panel<AppearancesPanel>
  tomorrow: Panel<AppearancesPanel>
  roster: Panel<RosterPanel>
  learning: Panel<LearningStats>
  quickActions: QuickAction[]
  reviewBanner: string
}
