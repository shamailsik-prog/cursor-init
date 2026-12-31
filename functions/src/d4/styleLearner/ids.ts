import type { StyleProfileScope } from "./types"

export function styleProfileDocId(firmId: string, scope: StyleProfileScope, partnerUserId: string | null): string {
  if (scope === "firm") return `${firmId}_firm`
  if (typeof partnerUserId !== "string" || partnerUserId.trim() === "") throw new Error("partner_user_required")
  return `${firmId}_partner_${partnerUserId}`
}