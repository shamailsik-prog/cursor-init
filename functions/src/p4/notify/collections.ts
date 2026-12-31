/** P4 Notification Centre collections. Named so the data-inventory scan sees them. */
export const P4_NOTIFICATIONS_COLLECTION = "p4_notifications"
export const P4_CHANNEL_PREFS_COLLECTION = "p4_channel_prefs"

/** In-app only. WhatsApp, SMS and email stay disabled (OR-1). */
export const P4_IN_APP_CHANNEL = "in_app" as const
export const P4_DISABLED_CHANNELS = ["whatsapp", "sms", "email"] as const
