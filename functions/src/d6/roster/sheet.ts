/**
 * Generated roster view. Markings stay on the matter; a moved hearing keeps the same advocates.
 * No cause-list fetch.
 */
import type { Classification } from "@/platform/p1/types"
import { daySpan, isDayKey, pktDayKey } from "@/lib/court-presence/time"
import { badQuery, labelled, maxClassification } from "./access"
import { ROSTER_BANNER } from "./types"

function stricter(a: string, b: string): string {
  const left = labelled(a)
  const right = labelled(b)
  if (left === null) return right ?? "privileged-restricted"
  if (right === null) return left
  return maxClassification(left, right)
}

export const MAX_RANGE_DAYS = 6

export type SheetMark = {
  matterId: string
  advocateId: string
  initials: string
  role: string
  classification: string
  title: string
}

export type SheetAppearance = {
  appearanceId: string
  matterId: string
  courtKey: string
  court: string
  dayKey: string
  scheduledAt: string
  scheduledMs: number
  classification: string
  briefHolderId: string
}

export type RosterAdvocate = { advocateId: string; initials: string; role: string }

export type RosterLine = {
  matterId: string
  title: string
  appearanceId: string | null
  courtKey: string
  court: string
  dayKey: string
  scheduledAt: string | null
  initials: string[]
  advocateIds: string[]
  classification: string
  noAppearance: boolean
}

export type Clash = {
  advocateId: string
  initials: string
  dayKey: string
  matterIds: string[]
  appearanceIds: string[]
}

export function parseRange(fromRaw: unknown, toRaw: unknown): { from: string; to: string } {
  if (typeof fromRaw !== "string" || typeof toRaw !== "string" || !isDayKey(fromRaw) || !isDayKey(toRaw)) throw badQuery()
  const span = daySpan(fromRaw, toRaw)
  if (span < 0 || span > MAX_RANGE_DAYS) throw badQuery()
  return { from: fromRaw, to: toRaw }
}

export function dayKeyOfAppearance(scheduledMs: number, storedDayKey: unknown): string | null {
  if (!Number.isFinite(scheduledMs) || scheduledMs <= 0) return null
  const computed = pktDayKey(scheduledMs)
  if (typeof storedDayKey === "string" && storedDayKey !== "" && !isDayKey(storedDayKey)) return null
  return computed
}

function inRange(dayKey: string, from: string, to: string): boolean {
  return dayKey >= from && dayKey <= to
}

export function buildRoster(input: {
  from: string
  to: string
  marks: SheetMark[]
  appearances: SheetAppearance[]
  groupBy: "court" | "associate"
}): {
  banner: string
  from: string
  to: string
  groupBy: "court" | "associate"
  lines: RosterLine[]
  groups: Array<{ key: string; label: string; lineIndexes: number[] }>
  unmarked: RosterLine[]
  clashes: Clash[]
  matterIds: string[]
  advocates: RosterAdvocate[]
  classification: string
} {
  const marksByMatter = new Map<string, SheetMark[]>()
  for (const mark of input.marks) {
    const list = marksByMatter.get(mark.matterId) ?? []
    list.push(mark)
    marksByMatter.set(mark.matterId, list)
  }
  const appearancesByMatter = new Map<string, SheetAppearance[]>()
  for (const appearance of input.appearances) {
    if (!inRange(appearance.dayKey, input.from, input.to)) continue
    if (!marksByMatter.has(appearance.matterId)) continue
    const list = appearancesByMatter.get(appearance.matterId) ?? []
    list.push(appearance)
    appearancesByMatter.set(appearance.matterId, list)
  }

  const lines: RosterLine[] = []
  const unmarked: RosterLine[] = []
  for (const [matterId, marks] of marksByMatter) {
    const sortedMarks = [...marks].sort((a, b) => a.initials.localeCompare(b.initials) || a.advocateId.localeCompare(b.advocateId))
    const advocates = sortedMarks.map((mark) => ({ advocateId: mark.advocateId, initials: mark.initials, role: mark.role }))
    const advocateIds = advocates.map((row) => row.advocateId)
    const initials = advocates.map((row) => row.initials)
    const title = sortedMarks[0]?.title ?? ""
    const classification = sortedMarks.reduce((best, mark) => stricter(best, mark.classification), "public")
    const hearings = (appearancesByMatter.get(matterId) ?? []).sort(
      (a, b) => a.scheduledMs - b.scheduledMs || a.appearanceId.localeCompare(b.appearanceId)
    )
    if (hearings.length === 0) {
      unmarked.push({
        matterId,
        title,
        appearanceId: null,
        courtKey: "",
        court: "",
        dayKey: "",
        scheduledAt: null,
        initials,
        advocateIds,
        classification,
        noAppearance: true,
      })
      continue
    }
    for (const hearing of hearings) {
      lines.push({
        matterId,
        title,
        appearanceId: hearing.appearanceId,
        courtKey: hearing.courtKey,
        court: hearing.court,
        dayKey: hearing.dayKey,
        scheduledAt: hearing.scheduledAt,
        initials,
        advocateIds,
        classification: stricter(hearing.classification, classification),
        noAppearance: false,
      })
    }
  }

  lines.sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.matterId.localeCompare(b.matterId))
  const groups = new Map<string, { key: string; label: string; lineIndexes: number[] }>()
  if (input.groupBy === "court") {
    lines.forEach((line, index) => {
      const key = line.courtKey || line.court || "unspecified-court"
      const group = groups.get(key) ?? { key, label: line.court || key, lineIndexes: [] }
      group.lineIndexes.push(index)
      groups.set(key, group)
    })
  } else {
    const initialsOf = new Map<string, string>()
    for (const mark of input.marks) initialsOf.set(mark.advocateId, mark.initials)
    lines.forEach((line, index) => {
      for (const advocateId of line.advocateIds) {
        const group = groups.get(advocateId) ?? { key: advocateId, label: initialsOf.get(advocateId) ?? advocateId, lineIndexes: [] }
        group.lineIndexes.push(index)
        groups.set(advocateId, group)
      }
    })
  }

  const clashes: Clash[] = []
  const byAdvocateDay = new Map<string, { advocateId: string; initials: string; dayKey: string; matterIds: Set<string>; appearanceIds: Set<string> }>()
  const advocateMeta = new Map<string, { initials: string; role: string }>()
  for (const mark of input.marks) {
    if (!advocateMeta.has(mark.advocateId)) advocateMeta.set(mark.advocateId, { initials: mark.initials, role: mark.role })
  }
  for (const line of lines) {
    for (const advocateId of line.advocateIds) {
      const key = `${advocateId}|${line.dayKey}`
      const bucket = byAdvocateDay.get(key) ?? {
        advocateId,
        initials: advocateMeta.get(advocateId)?.initials ?? "",
        dayKey: line.dayKey,
        matterIds: new Set<string>(),
        appearanceIds: new Set<string>(),
      }
      bucket.matterIds.add(line.matterId)
      if (line.appearanceId) bucket.appearanceIds.add(line.appearanceId)
      byAdvocateDay.set(key, bucket)
    }
  }
  for (const bucket of byAdvocateDay.values()) {
    if (bucket.appearanceIds.size < 2) continue
    clashes.push({
      advocateId: bucket.advocateId,
      initials: bucket.initials,
      dayKey: bucket.dayKey,
      matterIds: [...bucket.matterIds].sort(),
      appearanceIds: [...bucket.appearanceIds].sort(),
    })
  }
  clashes.sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.advocateId.localeCompare(b.advocateId))

  const matterIds = [...marksByMatter.keys()].sort()
  let classification: Classification = "public"
  for (const line of [...lines, ...unmarked]) {
    const label = labelled(line.classification)
    if (label) classification = maxClassification(classification, label)
  }

  return {
    banner: ROSTER_BANNER,
    from: input.from,
    to: input.to,
    groupBy: input.groupBy,
    lines,
    groups: [...groups.values()]
      .map((group) => ({
        ...group,
        lineIndexes: [...group.lineIndexes].sort((a, b) => {
          const left = lines[a]
          const right = lines[b]
          return (left?.dayKey ?? "").localeCompare(right?.dayKey ?? "") || (left?.matterId ?? "").localeCompare(right?.matterId ?? "")
        }),
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    unmarked: unmarked.sort((a, b) => a.matterId.localeCompare(b.matterId)),
    clashes,
    matterIds,
    advocates: [...advocateMeta.entries()]
      .map(([advocateId, meta]) => ({ advocateId, initials: meta.initials, role: meta.role }))
      .sort((a, b) => a.advocateId.localeCompare(b.advocateId)),
    classification,
  }
}

export function sheetText(sheet: ReturnType<typeof buildRoster>): string {
  const lines = [sheet.banner, "", `Range ${sheet.from} to ${sheet.to}`, `Grouped by ${sheet.groupBy}`, ""]
  lines.push("Advocates")
  if (sheet.advocates.length === 0) lines.push("None")
  for (const advocate of sheet.advocates) lines.push(`${advocate.advocateId} ${advocate.initials} ${advocate.role}`)
  lines.push("")
  for (const group of sheet.groups) {
    lines.push(`${group.label} (${group.lineIndexes.length})`)
  }
  lines.push("")
  for (const line of sheet.lines) {
    lines.push(
      `${line.dayKey} ${line.court || line.courtKey} ${line.title || line.matterId} (${line.advocateIds.length} advocates) ${line.classification}`
    )
  }
  lines.push("")
  lines.push("Marked matters with no appearance in this period")
  if (sheet.unmarked.length === 0) lines.push("None")
  for (const line of sheet.unmarked) {
    lines.push(`${line.title || line.matterId} (${line.advocateIds.length} advocates)`)
  }
  lines.push("")
  lines.push("Same-advocate scheduling clashes")
  if (sheet.clashes.length === 0) lines.push("None")
  for (const clash of sheet.clashes) {
    lines.push(`${clash.dayKey} ${clash.initials} ${clash.matterIds.join(", ")}`)
  }
  lines.push("")
  lines.push("[REQUIRES VERIFICATION]")
  return lines.join("\n")
}
