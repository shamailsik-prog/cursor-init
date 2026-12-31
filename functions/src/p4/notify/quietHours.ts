import { PKT_OFFSET_MS } from "@/lib/court-presence/time"

/** Quiet hours are evaluated in Asia/Karachi (PKT, UTC+5, no DST). */
export const NOTIFY_TIMEZONE = "Asia/Karachi" as const

export type QuietHours = { start: string; end: string }

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parseHhMm(value: unknown): string | null {
  if (typeof value !== "string" || !HHMM.test(value)) return null
  return value
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number)
  return h * 60 + m
}

/** Minutes past midnight in Asia/Karachi. */
export function pktMinutes(ms: number): number {
  const pkt = new Date(ms + PKT_OFFSET_MS)
  return pkt.getUTCHours() * 60 + pkt.getUTCMinutes()
}

/**
 * True when `nowMs` falls in the quiet window. Equal start and end means the
 * window is empty (never quiet). Overnight windows wrap midnight.
 */
export function inQuietHours(nowMs: number, quiet: QuietHours | null): boolean {
  if (!quiet) return false
  const start = minutesOf(quiet.start)
  const end = minutesOf(quiet.end)
  if (start === end) return false
  const now = pktMinutes(nowMs)
  if (start < end) return now >= start && now < end
  return now >= start || now < end
}
