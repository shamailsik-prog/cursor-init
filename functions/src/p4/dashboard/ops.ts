/**
 * L4.8 Command Dashboard. Spec section L4.8 / L9.4.
 * Role-aware, Asia/Karachi, read-only. Does not persist notifications.
 * Clients, interns and accounts are denied (404). No WhatsApp, SMS, or court dispatch.
 */
import { pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import type { FirmOperation } from "../../p5/common"
import { requireDashboard } from "./access"
import { assembleDashboard, quickActions } from "./assemble"
import { loadRoster, loadToday, loadTomorrow } from "./appearances"
import { loadLearning } from "./learning"
import { loadOutstanding } from "./outstanding"
import {
  DASHBOARD_TIMEZONE,
  type AppearancesPanel,
  type DashboardView,
  type LearningStats,
  type OutstandingPanel,
  type RosterPanel,
} from "./types"

function nowOf(session: { now?: number }): number {
  return session.now ?? Date.now()
}

function dayKeys(nowMs: number): { dayKey: string; tomorrowKey: string } {
  const dayKey = pktDayKey(nowMs)
  return { dayKey, tomorrowKey: pktDayKey(pktDayStartMs(dayKey) + 24 * 60 * 60 * 1000) }
}

export const getDashboardOp: FirmOperation<DashboardView> = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "dashboard",
  run: async (session, _data, audit) => {
    const { caller } = session
    const role = await requireDashboard(caller, audit)
    const nowMs = nowOf(session)
    const keys = dayKeys(nowMs)
    const view = await assembleDashboard(caller, role, nowMs, keys.dayKey, keys.tomorrowKey)
    await audit.allow()
    return view
  },
}

export const getOutstandingOp: FirmOperation<{ timezone: typeof DASHBOARD_TIMEZONE } & OutstandingPanel> = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "dashboard",
  run: async (session, _data, audit) => {
    const { caller } = session
    await requireDashboard(caller, audit)
    const panel = await loadOutstanding(caller, new Map(), new Map())
    await audit.allow()
    return { timezone: DASHBOARD_TIMEZONE, ...panel }
  },
}

export const getTomorrowOp: FirmOperation<{ timezone: typeof DASHBOARD_TIMEZONE } & AppearancesPanel> = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "dashboard",
  run: async (session, _data, audit) => {
    const { caller } = session
    await requireDashboard(caller, audit)
    const nowMs = nowOf(session)
    const panel = await loadTomorrow(caller, nowMs, new Map(), new Map())
    await audit.allow()
    return { timezone: DASHBOARD_TIMEZONE, ...panel }
  },
}

export const getRosterPanelOp: FirmOperation<{ timezone: typeof DASHBOARD_TIMEZONE; role: string } & RosterPanel> = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "dashboard",
  run: async (session, _data, audit) => {
    const { caller } = session
    const role = await requireDashboard(caller, audit)
    const nowMs = nowOf(session)
    const panel = await loadRoster(caller, role, nowMs, new Map(), new Map())
    await audit.allow()
    return { timezone: DASHBOARD_TIMEZONE, role, ...panel }
  },
}

export const getLearningStatsOp: FirmOperation<{ timezone: typeof DASHBOARD_TIMEZONE } & LearningStats> = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "dashboard",
  run: async (session, _data, audit) => {
    const { caller } = session
    await requireDashboard(caller, audit)
    const nowMs = nowOf(session)
    const panel = await loadLearning(caller, nowMs, new Map(), new Map())
    await audit.allow()
    return { timezone: DASHBOARD_TIMEZONE, ...panel }
  },
}

export { quickActions }
