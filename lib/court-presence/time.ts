/** Pakistan Standard Time is UTC+5 and does not observe daylight saving. */
export const PKT_OFFSET_MS = 5 * 60 * 60 * 1000

/**
 * An open visit stops blocking the next check-in after this long.
 * Operational timeout, not a limitation period.
 */
export const OPEN_VISIT_MAX_MS = 18 * 60 * 60 * 1000

export function pktDayKey(ms: number): string {
  const pkt = new Date(ms + PKT_OFFSET_MS)
  const y = pkt.getUTCFullYear()
  const m = String(pkt.getUTCMonth() + 1).padStart(2, "0")
  const d = String(pkt.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function isDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/** Inclusive start of the Pakistan civil day, as a UTC epoch millisecond. */
export function pktDayStartMs(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map(Number)
  return Date.UTC(y, m - 1, d) - PKT_OFFSET_MS
}

export function pktDayEndMs(dayKey: string): number {
  return pktDayStartMs(dayKey) + 24 * 60 * 60 * 1000
}

export function durationMins(inMs: number, outMs: number): number {
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs) || outMs < inMs) return 0
  return Math.floor((outMs - inMs) / 60_000)
}

/** Inclusive day span. A reversed range is negative. */
export function daySpan(fromKey: string, toKey: string): number {
  const from = pktDayStartMs(fromKey)
  const to = pktDayStartMs(toKey)
  return Math.round((to - from) / (24 * 60 * 60 * 1000))
}
