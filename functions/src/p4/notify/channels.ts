import { HttpError } from "../../http/errors"
import { P4_IN_APP_CHANNEL } from "./collections"

const bad = (code: string) => new HttpError(400, code)

/** Keys setChannelPrefs may carry. Anything else is refused. */
const ALLOWED_KEYS = new Set(["channel", "channels", "quietHours"])

/** Top-level delivery fields that stay disabled (OR-1). Presence alone is 400. */
const DISABLED_FIELDS = ["whatsapp", "sms", "email", "push", "webhook", "delivery"] as const

/**
 * In-app is the only live channel. WhatsApp, SMS, email, push, webhook and
 * delivery, an empty or non-string channel, and any channel other than exactly
 * `in_app`, are 400.
 */
export function requireInAppOnly(data: Record<string, unknown>): { in_app: true } {
  for (const field of DISABLED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(data, field)) throw bad("channel_disabled")
  }
  for (const key of Object.keys(data)) {
    if (!ALLOWED_KEYS.has(key)) throw bad("invalid_body")
  }
  if (Object.prototype.hasOwnProperty.call(data, "channel")) {
    if (typeof data.channel !== "string" || data.channel !== P4_IN_APP_CHANNEL) throw bad("channel_disabled")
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
