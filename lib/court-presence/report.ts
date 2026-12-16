import { durationMins } from "./time"

export type AttendanceKind = "check_in" | "check_out" | "correction"
export type AttendanceSource = "geofence" | "manual"
export type AttendanceDisposition = "accepted" | "flagged" | "rejected"

/** A log as the report sees it. Coordinates are never on this type. */
export type AttendanceFact = {
  logId: string
  advocateId: string
  initials: string
  courtKey: string
  court: string
  kind: AttendanceKind
  source: AttendanceSource
  disposition: AttendanceDisposition
  atMs: number
  visitId: string | null
  casesAttended: readonly string[]
  flagged: boolean
  correctsLogId: string | null
  correctedAtMs: number | null
  /** The 18-hour auto-close. The duration is unknown; it is not the timeout itself. */
  unknownDuration?: boolean
}

export type EffectiveFact = AttendanceFact & { corrected: boolean }

export type VisitRow = {
  visitId: string | null
  advocateId: string
  initials: string
  courtKey: string
  court: string
  inMs: number | null
  outMs: number | null
  durationMins: number | null
  source: AttendanceSource
  /** How the visit was closed. Null while it is still open. */
  checkOutSource: AttendanceSource | null
  /** `auto_closed` when the open-visit timeout closed it and the duration was not measured. */
  durationStatus: "known" | "auto_closed" | null
  flagged: boolean
  casesAttended: string[]
  corrected: boolean
}

/** Latest correction per target log replaces the displayed time. The original fact is not mutated. */
export function applyCorrections(logs: readonly AttendanceFact[]): EffectiveFact[] {
  const latest = new Map<string, AttendanceFact>()
  for (const log of logs) {
    if (log.kind !== "correction" || !log.correctsLogId) continue
    const prev = latest.get(log.correctsLogId)
    if (!prev || log.atMs >= prev.atMs) latest.set(log.correctsLogId, log)
  }
  return logs
    .filter((log) => log.kind !== "correction")
    .map((log) => {
      const correction = latest.get(log.logId)
      if (!correction || correction.correctedAtMs === null) return { ...log, corrected: false }
      return { ...log, atMs: correction.correctedAtMs, corrected: true }
    })
}

function visitFrom(checkIn: EffectiveFact, checkOut: EffectiveFact | null): VisitRow {
  const cases = new Set<string>(checkIn.casesAttended)
  if (checkOut) for (const id of checkOut.casesAttended) cases.add(id)
  const inMs = checkIn.atMs
  const outMs = checkOut ? checkOut.atMs : null
  const unknown = checkOut?.unknownDuration === true
  return {
    visitId: checkIn.visitId,
    advocateId: checkIn.advocateId,
    initials: checkIn.initials,
    courtKey: checkIn.courtKey,
    court: checkIn.court,
    inMs,
    outMs,
    durationMins: outMs === null || unknown ? null : durationMins(inMs, outMs),
    source: checkIn.source,
    checkOutSource: checkOut ? checkOut.source : null,
    durationStatus: unknown ? "auto_closed" : outMs === null ? null : "known",
    flagged: checkIn.flagged || (checkOut?.flagged ?? false),
    casesAttended: [...cases],
    corrected: checkIn.corrected || (checkOut?.corrected ?? false),
  }
}

function kindRank(kind: AttendanceKind): number {
  if (kind === "check_in") return 0
  if (kind === "check_out") return 1
  return 2
}

/** Same-millisecond rows stay in one order: check-in, then check-out, then log id. */
function byTime(a: EffectiveFact, b: EffectiveFact): number {
  return a.atMs - b.atMs || kindRank(a.kind) - kindRank(b.kind) || a.logId.localeCompare(b.logId)
}

/** Logs with no visit id, paired in time for one advocate at one court. */
function pairLoose(rows: readonly EffectiveFact[]): VisitRow[] {
  const groups = new Map<string, EffectiveFact[]>()
  for (const row of rows) {
    const key = `${row.advocateId}\0${row.courtKey}`
    const list = groups.get(key)
    if (list) list.push(row)
    else groups.set(key, [row])
  }
  const visits: VisitRow[] = []
  for (const list of groups.values()) {
    list.sort(byTime)
    let open: EffectiveFact | null = null
    for (const row of list) {
      if (row.kind === "check_in") {
        if (open) visits.push(visitFrom(open, null))
        open = row
      } else if (row.kind === "check_out" && open) {
        visits.push(visitFrom(open, row))
        open = null
      }
    }
    if (open) visits.push(visitFrom(open, null))
  }
  return visits
}

/**
 * Pair each check-in with the check-out that names the same visit.
 * Corrected display times are applied first and do not move a check-out onto another visit.
 * Rejected attempts are omitted. A check-in with no check-out stays open.
 * A log that names no visit falls back to time order for that advocate and court.
 */
export function visitsFromLogs(logs: readonly AttendanceFact[]): VisitRow[] {
  const rows = applyCorrections(logs).filter((log) => log.disposition !== "rejected" && (log.kind === "check_in" || log.kind === "check_out"))
  const byVisit = new Map<string, EffectiveFact[]>()
  const loose: EffectiveFact[] = []
  for (const row of rows) {
    if (!row.visitId) {
      loose.push(row)
      continue
    }
    const list = byVisit.get(row.visitId)
    if (list) list.push(row)
    else byVisit.set(row.visitId, [row])
  }
  const visits: VisitRow[] = []
  for (const list of byVisit.values()) {
    const checkIn = list.filter((row) => row.kind === "check_in").sort(byTime)[0]
    if (!checkIn) continue
    const checkOut = list.filter((row) => row.kind === "check_out").sort(byTime)[0] ?? null
    visits.push(visitFrom(checkIn, checkOut))
  }
  visits.push(...pairLoose(loose))
  visits.sort(
    (a, b) =>
      (a.inMs ?? 0) - (b.inMs ?? 0) ||
      a.advocateId.localeCompare(b.advocateId) ||
      a.courtKey.localeCompare(b.courtKey) ||
      (a.visitId ?? "").localeCompare(b.visitId ?? "")
  )
  return visits
}

export type AppearanceFact = {
  appearanceId: string
  matterId: string
  court: string
  bench: string
  dayKey: string
  scheduledAt: string
  briefHolderId: string
  briefHolderInitials: string
  appearedById: string | null
  appearedByInitials: string | null
  outcome: string | null
}

export type LawyerCoverage = {
  advocateId: string
  initials: string
  asBriefHolder: number
  appeared: number
  briefHeldByOther: number
}

export type CourtCoverage = {
  court: string
  hearings: number
  withAdvocate: number
  withOutcome: number
  uncovered: number
}

export type Coverage = {
  byLawyer: LawyerCoverage[]
  byCourt: CourtCoverage[]
  hearings: number
  uncovered: number
}

export function coverageOf(rows: readonly AppearanceFact[]): Coverage {
  const lawyers = new Map<string, LawyerCoverage>()
  const courts = new Map<string, CourtCoverage>()
  let uncovered = 0
  const lawyer = (id: string, initials: string): LawyerCoverage => {
    const found = lawyers.get(id)
    if (found) {
      if (found.initials === "" && initials !== "") found.initials = initials
      return found
    }
    const created: LawyerCoverage = { advocateId: id, initials, asBriefHolder: 0, appeared: 0, briefHeldByOther: 0 }
    lawyers.set(id, created)
    return created
  }
  for (const row of rows) {
    const court = courts.get(row.court) ?? { court: row.court, hearings: 0, withAdvocate: 0, withOutcome: 0, uncovered: 0 }
    court.hearings += 1
    if (row.briefHolderId) lawyer(row.briefHolderId, row.briefHolderInitials).asBriefHolder += 1
    if (row.appearedById) {
      lawyer(row.appearedById, row.appearedByInitials ?? "").appeared += 1
      court.withAdvocate += 1
      if (row.briefHolderId && row.appearedById !== row.briefHolderId) {
        lawyer(row.briefHolderId, row.briefHolderInitials).briefHeldByOther += 1
      }
    } else {
      uncovered += 1
      court.uncovered += 1
    }
    if (row.outcome) court.withOutcome += 1
    courts.set(row.court, court)
  }
  const byId = (a: { advocateId?: string; court?: string }, b: { advocateId?: string; court?: string }) =>
    (a.advocateId ?? a.court ?? "").localeCompare(b.advocateId ?? b.court ?? "")
  return {
    byLawyer: [...lawyers.values()].sort(byId),
    byCourt: [...courts.values()].sort(byId),
    hearings: rows.length,
    uncovered,
  }
}

export function calendarOf(rows: readonly AppearanceFact[]): { date: string; items: AppearanceFact[] }[] {
  const days = new Map<string, AppearanceFact[]>()
  for (const row of rows) {
    const list = days.get(row.dayKey)
    if (list) list.push(row)
    else days.set(row.dayKey, [row])
  }
  return [...days.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, items]) => ({
      date,
      items: items.slice().sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.appearanceId.localeCompare(b.appearanceId)),
    }))
}
