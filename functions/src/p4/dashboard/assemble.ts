import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { loadRoster, loadToday, loadTomorrow } from "./appearances"
import type { LabelCache, MemberCache } from "./access"
import { loadLearning } from "./learning"
import { loadNotices } from "./notices"
import { loadOutstanding } from "./outstanding"
import {
  DASHBOARD_TIMEZONE,
  REQUIRES_VERIFICATION,
  type DashboardRole,
  type DashboardView,
  type Panel,
  type QuickAction,
} from "./types"

export function quickActions(role: DashboardRole): QuickAction[] {
  const court = { id: "court_presence", href: "/practice/court-presence", label: "Court presence" }
  const notices = { id: "notifications", href: "/practice/notifications", label: "Notifications" }
  const knowledge = { id: "knowledge", href: "/practice/knowledge", label: "Knowledge" }
  if (role === "clerk") {
    return [
      { id: "intake", href: "/practice/intake", label: "Client intake" },
      court,
      notices,
    ]
  }
  const actions: QuickAction[] = [
    { id: "open_matter", href: "/practice/matters/open", label: "Open matter" },
    { id: "draft_critique", href: "/practice/draft-critique", label: "Draft critique" },
    court,
    notices,
    knowledge,
    { id: "style_profile", href: "/practice/style-profile", label: "Style profile" },
  ]
  if (role === "partner") {
    actions.unshift({ id: "conflicts", href: "/practice/conflicts", label: "Conflict check" })
  }
  return actions
}

async function settle<T extends object>(work: Promise<T>): Promise<Panel<T>> {
  try {
    return { available: true, ...(await work) }
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    return { available: false }
  }
}

export async function assembleDashboard(
  caller: Caller,
  role: DashboardRole,
  nowMs: number,
  dayKey: string,
  tomorrowKey: string
): Promise<DashboardView> {
  const labels: LabelCache = new Map()
  const members: MemberCache = new Map()
  const [notices, outstanding, today, tomorrow, roster, learning] = await Promise.all([
    settle(loadNotices(caller, nowMs, labels, members)),
    settle(loadOutstanding(caller, labels, members)),
    settle(loadToday(caller, nowMs, labels, members)),
    settle(loadTomorrow(caller, nowMs, labels, members)),
    settle(loadRoster(caller, role, nowMs, labels, members)),
    settle(loadLearning(caller, nowMs, labels, members)),
  ])
  return {
    timezone: DASHBOARD_TIMEZONE,
    role,
    dayKey,
    tomorrowKey,
    notices,
    outstanding,
    today,
    tomorrow,
    roster,
    learning,
    quickActions: quickActions(role),
    reviewBanner: `Command dashboard. In-app only. Titles are as stored. Any legal point is ${REQUIRES_VERIFICATION}.`,
  }
}
