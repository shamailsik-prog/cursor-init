import type { Classification } from "@/platform/p1/types"
import type { DocumentData } from "firebase-admin/firestore"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { membershipIsActive } from "../../d5/internalDiscovery/membership"
import { maxClassification } from "../../d5/knowledge/classify"
import { adminDb } from "../../admin"
import type { Caller, Role } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type CallAudit } from "../../p5/common"
import { checkPermission } from "../../p5/permission"
import { HttpError } from "../../http/errors"
import { DASHBOARD_ROLES, type DashboardRole, isDashboardRole } from "./types"
import { notFound, refuseAccess } from "./errors"

export type LabelCache = Map<string, Classification | null>
export type MemberCache = Map<string, boolean>

export function withinClearance(classification: Classification, clearance: Classification): boolean {
  return rankOf(classification) <= rankOf(clearance)
}

export function storedLabel(row: DocumentData): Classification | null {
  return isKnownClassification(row.classification) ? row.classification : null
}

export async function requireDashboard(caller: Caller, audit: CallAudit): Promise<DashboardRole> {
  audit.firmId = caller.firmId
  audit.target = "dashboard"
  if (!isDashboardRole(caller.role)) throw notFound()
  const decision = await checkPermission(caller, "notify.read")
  if (decision.reason === "audit_unavailable") throw new HttpError(503, "audit_unavailable")
  if (!decision.allow) throw notFound()
  return caller.role
}

export async function activeMember(caller: Caller, matterId: string, cache: MemberCache): Promise<boolean> {
  if (!isSafeDocId(matterId)) return false
  if (cache.has(matterId)) return cache.get(matterId) === true
  const snap = await adminDb().collection("matter_members").doc(`${matterId}_${caller.uid}`).get()
  if (!snap.exists) {
    cache.set(matterId, false)
    return false
  }
  const row = snap.data()
  if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) {
    cache.set(matterId, false)
    return false
  }
  const ok = membershipIsActive(row)
  cache.set(matterId, ok)
  return ok
}

export async function liveMatterLabel(
  caller: Caller,
  matterId: string,
  labels: LabelCache,
  members: MemberCache
): Promise<Classification | null> {
  if (labels.has(matterId)) return labels.get(matterId) ?? null
  let live: Classification | null = null
  if (isSafeDocId(matterId)) {
    const [matterSnap, tombSnap] = await Promise.all([
      adminDb().collection("matters").doc(matterId).get(),
      adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
    ])
    const matter = matterSnap.data()
    const tomb = tombSnap.data()
    if (
      matter &&
      matter.firmId === caller.firmId &&
      !tombSnap.exists &&
      !isTombstoneFor(tomb, caller.firmId, matterId) &&
      isKnownClassification(matter.classification) &&
      (await activeMember(caller, matterId, members)) &&
      withinClearance(matter.classification, caller.clearanceLevel)
    ) {
      live = matter.classification
    }
  }
  labels.set(matterId, live)
  return live
}

export async function foldMatterItem(
  caller: Caller,
  matterId: string,
  stored: Classification | null,
  labels: LabelCache,
  members: MemberCache
): Promise<Classification | null> {
  if (stored === null) return null
  if (!withinClearance(stored, caller.clearanceLevel)) return null
  const matter = await liveMatterLabel(caller, matterId, labels, members)
  if (matter === null) return null
  const folded = maxClassification(stored, matter)
  if (!withinClearance(folded, caller.clearanceLevel)) return null
  return folded
}

export function dashboardRoleOf(role: Role): DashboardRole | null {
  return isDashboardRole(role) ? role : null
}

export { DASHBOARD_ROLES, refuseAccess, notFound }
