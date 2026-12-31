import { HttpError } from "../../http/errors"
import { P4_DISABLED_CHANNELS, P4_IN_APP_CHANNEL } from "./collections"

const bad = (code: string) => new HttpError(400, code)

const DISABLED = new Set<string>(P4_DISABLED_CHANNELS)

function rejectIfDisabled(name: string): void {
  const key = name.trim().toLowerCase()
  if (key === P4_IN_APP_CHANNEL) return
  if (DISABLED.has(key) || key !== "") throw bad("channel_disabled")
}

/**
 * In-app is the only live channel. WhatsApp, SMS and email, and any other
 * named channel, are 400 `channel_disabled`.
 */
export function requireInAppOnly(data: Record<string, unknown>): { in_app: true } {
  if (typeof data.channel === "string") rejectIfDisabled(data.channel)
  if (data.whatsapp !== undefined || data.sms !== undefined || data.email !== undefined) {
    throw bad("channel_disabled")
  }
  const channels = data.channels
  if (channels !== undefined) {
    if (channels === null || typeof channels !== "object" || Array.isArray(channels)) throw bad("invalid_body")
    for (const [name, value] of Object.entries(channels as Record<string, unknown>)) {
      if (name !== P4_IN_APP_CHANNEL) throw bad("channel_disabled")
      if (value !== true) throw bad("invalid_body")
    }
  }
  return { in_app: true }
}
