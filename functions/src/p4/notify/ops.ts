/**
 * P4 Notification Centre (in-app only). Spec section P4.
 * Skeleton: permission is checked; derivation and persistence land in the next commits.
 */
import { HttpError } from "../../http/errors"
import type { FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"

const notReady = () => new HttpError(503, "notify_unwired")

export const getNotificationsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.read",
  target: "p4_notifications",
  run: async ({ caller }) => {
    await requirePermission(caller, "notify.read")
    throw notReady()
  },
}

export const markReadOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.mark_read",
  target: "p4_notifications",
  run: async ({ caller }) => {
    await requirePermission(caller, "notify.mark_read")
    throw notReady()
  },
}

export const setChannelPrefsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "notify.prefs",
  target: "p4_channel_prefs",
  run: async ({ caller }) => {
    await requirePermission(caller, "notify.prefs")
    throw notReady()
  },
}
