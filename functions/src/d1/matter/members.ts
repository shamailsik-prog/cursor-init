import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { canonicalMatterMemberDocument, matterMemberDocId, readMatterDocument, type MatterDocument } from "@/platform/d1/matterDocument"
import { decide } from "@/platform/p5/permissionDecision"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isSafeDocId, parseRole, parseUid, type CallAudit, type Data, type FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { seatMemberRefusal } from "./seat"

/**
 * Matter membership (B3-01, R2-06). Only an active partner who is already a member of the matter
 * may list, add, remove, or set a role. No role is exempt, including the founding partner: a
 * non-member cannot manage members, and nobody adds themselves (`self_assignment_forbidden`).
 * Firm-role changes stay on the identity admin flow. This module never calls setUserClaims.
 *
 * The assignee must be an active staff user of the same firm, cleared for the matter's current label.
 * A missing user and a user of another firm get the same `user_not_found`, so the answer does not
 * say which. The membership row carries the matter's label, `matterId`, and the role on this matter.
 * The last guarding partner stays: a row with no role counts as partner, and the count includes
 * only an active user whose firm role is partner. A deactivated partner does not count.
 * Manage rights follow the caller's own matter row: an active matter partner, not the firm role
 * alone. A partner demoted on the matter cannot change members. A matter holds at most 100
 * members. An allow audit row is written inside the write transaction and carries the role and
 * membership before and after. A refusal writes a deny row and no allow.
 */

const STAFF_ROLES: ReadonlySet<string> = new Set(["partner", "associate", "clerk", "intern"])
const MEMBER_SCAN_LIMIT = 100

const members = () => adminDb().collection("matter_members")
const matters = () => adminDb().collection("matters")
const users = () => adminDb().collection("users")

const badQuery = () => new HttpError(400, "invalid_query")

function parseMatterId(value: unknown): string {
  if (!isSafeDocId(value)) throw badQuery()
  return value
}

function managementDecision(
  caller: Caller,
  matter: { firmId: string; classification: unknown; deleted?: boolean },
  isMember: boolean,
) {
  return decide(caller, "matter.manage_members", matter, isMember)
}

function refuseCode(reason: string): HttpError {
  if (reason === "cross-firm") return new HttpError(404, "not_found")
  if (reason === "audit_unavailable") return new HttpError(503, "audit_unavailable")
  return new HttpError(403, reason === "partner-only" ? "partner_only" : reason.replaceAll("-", "_"))
}

function matterOf(data: DocumentData | undefined, firmId: string): MatterDocument {
  if (!data || data.firmId !== firmId) throw new HttpError(404, "not_found")
  const matter = readMatterDocument(data)
  if (!matter) throw new HttpError(409, "matter_malformed")
  return matter
}

/** The live matter, or 403 matter_deleted when this firm has tombstoned it. */
function liveMatter(firmId: string, matterId: string, data: DocumentData | undefined, tomb: DocumentData | undefined): MatterDocument {
  if (isTombstoneFor(tomb, firmId, matterId)) throw new HttpError(403, "matter_deleted")
  return matterOf(data, firmId)
}

function storedRole(data: DocumentData | undefined): string | null {
  const role = data?.role
  return typeof role === "string" ? role : null
}

/** Before and after for an add, a role change, or a removal. Set before the row is staged. */
function stampMembership(
  audit: CallAudit,
  change: { fromRole: string | null; toRole: string | null; fromActive: boolean; toActive: boolean },
): void {
  audit.fromRole = change.fromRole
  audit.toRole = change.toRole
  audit.fromActive = change.fromActive
  audit.toActive = change.toActive
}

/**
 * An active matter partner, cleared for the matter's label. A founding partner who is not a
 * member is `not_member`. A firm partner whose matter role is not partner is `role_not_permitted`.
 * An allow is not written here. The write transaction stages it. A refusal writes a deny.
 */
async function authorise(caller: Caller, matterId: string): Promise<MatterDocument> {
  const [matterSnap, tombSnap, memberSnap, userSnap] = await Promise.all([
    matters().doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
    members().doc(matterMemberDocId(matterId, caller.uid)).get(),
    users().doc(caller.uid).get(),
  ])
  const matter = liveMatter(caller.firmId, matterId, matterSnap.data(), tombSnap.data())
  const isMember = memberSnap.exists && memberSnap.get("firmId") === caller.firmId
  const view = { firmId: matter.firmId, classification: matter.classification, deleted: false }
  const decision = managementDecision(caller, view, isMember)
  if (decision.allow && activeMatterPartner(memberSnap.data(), userSnap.data(), caller.firmId)) return matter
  if (isMember && decision.allow) {
    throw new HttpError(403, storedRoleCountsAsPartner(memberSnap.data()) ? "inactive_user" : "role_not_permitted")
  }
  try {
    await requirePermission(caller, "matter.manage_members", matterId)
  } catch (err) {
    if (err instanceof HttpError && err.code === "cross_firm") throw new HttpError(404, "not_found")
    throw err
  }
  throw refuseCode(decision.reason)
}

/**
 * Re-reads the matter, the caller's membership, and the caller's user inside the write.
 * A demotion committed before this read refuses the write. Nothing is committed.
 */
async function assertStillManager(tx: Transaction, caller: Caller, matterId: string): Promise<MatterDocument> {
  const matterSnap = await tx.get(matters().doc(matterId))
  const tombSnap = await tx.get(adminDb().collection(MATTER_TOMBSTONES).doc(matterId))
  const matter = liveMatter(caller.firmId, matterId, matterSnap.data(), tombSnap.data())
  const memberSnap = await tx.get(members().doc(matterMemberDocId(matterId, caller.uid)))
  const userSnap = await tx.get(users().doc(caller.uid))
  const isMember = memberSnap.exists && memberSnap.get("firmId") === caller.firmId
  const view = { firmId: matter.firmId, classification: matter.classification, deleted: false }
  const decision = managementDecision(caller, view, isMember)
  if (decision.allow && activeMatterPartner(memberSnap.data(), userSnap.data(), caller.firmId)) return matter
  if (isMember && decision.allow) {
    throw new HttpError(403, storedRoleCountsAsPartner(memberSnap.data()) ? "inactive_user" : "role_not_permitted")
  }
  throw refuseCode(decision.reason)
}

/**
 * Why this user cannot be seated. A missing user and a user of another firm are the same
 * `user_not_found`. Inactive or a non-staff role is invalid_member. A clearance below the
 * matter's label is assignee_clearance.
 */
function refuseAssignee(user: DocumentData | undefined, firmId: string, classification: Classification): void {
  if (!user || user.firmId !== firmId) throw new HttpError(404, "user_not_found")
  const refusal = seatMemberRefusal(user, firmId, classification)
  if (refusal === "invalid_member") {
    throw new HttpError(400, "invalid_member", "That person is not an active member of this firm.")
  }
  if (refusal === "assignee_clearance") {
    throw new HttpError(403, "assignee_clearance", "That person is not cleared for this matter's label.")
  }
}

function explicitStaffRole(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null
  const role = parseRole(value)
  if (!STAFF_ROLES.has(role)) throw new HttpError(400, "invalid_role")
  return role
}

function staffRoleOf(user: DocumentData | undefined): string {
  const role = user?.role
  if (typeof role !== "string" || !STAFF_ROLES.has(role)) throw new HttpError(400, "invalid_role")
  return role
}

/** A legacy row with no role counts as partner. An explicit other role does not. */
function storedRoleCountsAsPartner(data: DocumentData | undefined): boolean {
  if (!data) return false
  if (!Object.prototype.hasOwnProperty.call(data, "role") || data.role == null) return true
  return data.role === "partner"
}

/** The caller's matter row is an active partner membership. Firm role alone does not grant this. */
function activeMatterPartner(member: DocumentData | undefined, user: DocumentData | undefined, firmId: string): boolean {
  return !!member && member.firmId === firmId && storedRoleCountsAsPartner(member) && !!user && user.firmId === firmId && user.active === true
}

/** Only an active user whose firm role is partner keeps the matter's last-partner seat. */
function activeFirmPartner(user: DocumentData | undefined, firmId: string): boolean {
  return !!user && user.firmId === firmId && user.active === true && user.role === "partner"
}

/** Same-firm membership rows. Over the scan limit, fail closed. Add uses its own cap check. */
async function roster(tx: Transaction, firmId: string, matterId: string) {
  const snap = await tx.get(members().where("matterId", "==", matterId).limit(MEMBER_SCAN_LIMIT + 1))
  if (snap.size > MEMBER_SCAN_LIMIT) throw new HttpError(409, "matter_members_over_limit")
  return snap.docs.filter((d) => d.get("firmId") === firmId)
}

/** User ids on this matter who currently count toward the last-partner guard. */
async function guardingPartnerIds(tx: Transaction, firmId: string, rows: Awaited<ReturnType<typeof roster>>): Promise<Set<string>> {
  const candidates = rows.filter((d) => storedRoleCountsAsPartner(d.data()))
  const ids = candidates.map((d) => d.get("userId")).filter((id): id is string => typeof id === "string" && isSafeDocId(id))
  const found = ids.length > 0 ? await tx.getAll(...ids.map((id) => users().doc(id))) : []
  const byId = new Map(found.map((d) => [d.id, d.data()]))
  return new Set(ids.filter((id) => activeFirmPartner(byId.get(id), firmId) && candidates.some((d) => d.get("userId") === id)))
}


function presentUser(user: DocumentData | undefined, firmId: string): { role: string | null; clearanceLevel: string | null; active: boolean } {
  if (!user || user.firmId !== firmId) return { role: null, clearanceLevel: null, active: false }
  return {
    role: typeof user.role === "string" ? user.role : null,
    clearanceLevel: typeof user.clearanceLevel === "string" ? user.clearanceLevel : null,
    active: user.active === true,
  }
}

type ListedMember = {
  userId: string
  role: string | null
  clearanceLevel: string | null
  active: boolean
  addedBy: string | null
}

/**
 * listMatterMembers(?matterId=) → the roster. The same gate as add and remove: an active partner
 * member. A founding partner who is not a member is refused, and so is every other non-member.
 */
export const listMatterMembersOp: FirmOperation<{ matterId: string; canManage: boolean; members: ListedMember[] }> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId)
    audit.target = `matters/${matterId}`
    const matter = await authorise(caller, matterId)
    const canManage = true
    audit.classification = matter.classification
    const snap = await members().where("matterId", "==", matterId).limit(MEMBER_SCAN_LIMIT + 1).get()
    if (snap.size > MEMBER_SCAN_LIMIT) throw new HttpError(409, "matter_members_over_limit")
    const rows = snap.docs.filter((d) => d.get("firmId") === caller.firmId)
    const ids = rows.map((d) => d.get("userId")).filter((id): id is string => typeof id === "string" && isSafeDocId(id))
    const found = ids.length > 0 ? await adminDb().getAll(...ids.map((id) => users().doc(id))) : []
    const byId = new Map(found.map((d) => [d.id, d.data()]))
    const listed: ListedMember[] = rows
      .map((d) => {
        const userId = d.get("userId")
        if (typeof userId !== "string") return null
        const addedBy = d.get("addedBy")
        const storedRole = d.get("role")
        return {
          userId,
          ...presentUser(byId.get(userId), caller.firmId),
          role: typeof storedRole === "string" ? storedRole : null,
          addedBy: typeof addedBy === "string" ? addedBy : null,
        }
      })
      .filter((row): row is ListedMember => row !== null)
      .sort((a, b) => a.userId.localeCompare(b.userId))
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { matterId, canManage, members: listed }
  },
}

/** addMatterMember({ matterId, userId }) → the new member. Refuses cross-firm, inactive, and uncleared assignees. */
export const addMatterMemberOp: FirmOperation<{ matterId: string; userId: string; role: string | null; classification: Classification }> = {
  auth: "firm",
  kind: "general",
  action: "matter.member.add",
  target: "matter_members",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId)
    const userId = parseUid(data.userId)
    audit.target = `matter_members/${matterId}_${userId}`
    const requestedRole = explicitStaffRole(data.role)
    stampMembership(audit, { fromRole: null, toRole: requestedRole, fromActive: false, toActive: false })
    if (userId === caller.uid) {
      throw new HttpError(403, "self_assignment_forbidden", "A partner cannot add themselves to a matter.")
    }
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    const result = await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      if (userId === caller.uid) throw new HttpError(403, "self_assignment_forbidden", "A partner cannot add themselves to a matter.")
      const userSnap = await tx.get(users().doc(userId))
      refuseAssignee(userSnap.data(), caller.firmId, matter.classification)
      const role = requestedRole ?? staffRoleOf(userSnap.data())
      stampMembership(audit, { fromRole: null, toRole: role, fromActive: false, toActive: false })
      const seated = await tx.get(members().where("matterId", "==", matterId).limit(MEMBER_SCAN_LIMIT + 1))
      const sameFirm = seated.docs.filter((d) => d.get("firmId") === caller.firmId)
      if (sameFirm.length >= MEMBER_SCAN_LIMIT) {
        throw new HttpError(409, "matter_members_limit_reached", "This matter already has 100 members.")
      }
      const ref = members().doc(matterMemberDocId(matterId, userId))
      if ((await tx.get(ref)).exists) throw new HttpError(409, "already_member")
      stampMembership(audit, { fromRole: null, toRole: role, fromActive: false, toActive: true })
      await audit.stage(tx, "allow", "member_added")
      tx.create(ref, {
        ...canonicalMatterMemberDocument({
          firmId: caller.firmId,
          matterId,
          userId,
          addedBy: caller.uid,
          classification: matter.classification,
        }),
        role,
        createdAt: FieldValue.serverTimestamp(),
      })
      return { matterId, userId, role, classification: matter.classification }
    })
    audit.committed()
    return result
  },
}

/** removeMatterMember({ matterId, userId }). The matter's last active partner stays. */
export const removeMatterMemberOp: FirmOperation<{ matterId: string; userId: string }> = {
  auth: "firm",
  kind: "general",
  action: "matter.member.remove",
  target: "matter_members",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId)
    const userId = parseUid(data.userId)
    audit.target = `matter_members/${matterId}_${userId}`
    const prior = await members().doc(matterMemberDocId(matterId, userId)).get()
    const priorHere = prior.exists && prior.get("firmId") === caller.firmId
    stampMembership(audit, {
      fromRole: priorHere ? storedRole(prior.data()) : null,
      toRole: null,
      fromActive: priorHere,
      toActive: false,
    })
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      audit.classification = matter.classification
      const ref = members().doc(matterMemberDocId(matterId, userId))
      const existing = await tx.get(ref)
      if (!existing.exists || existing.get("firmId") !== caller.firmId) {
        stampMembership(audit, { fromRole: null, toRole: null, fromActive: false, toActive: false })
        throw new HttpError(404, "member_not_found")
      }
      stampMembership(audit, { fromRole: storedRole(existing.data()), toRole: null, fromActive: true, toActive: false })
      const rows = await roster(tx, caller.firmId, matterId)
      const guarding = await guardingPartnerIds(tx, caller.firmId, rows)
      if (guarding.has(userId) && guarding.size <= 1) {
        throw new HttpError(409, "last_partner", "This matter must keep a partner.")
      }
      await audit.stage(tx, "allow", "member_removed")
      tx.delete(ref)
    })
    audit.committed()
    return { matterId, userId }
  },
}

/**
 * setMatterMemberRole({ matterId, userId, role }). The role is stored on this matter's membership
 * row only. Firm role and custom claims stay on the identity admin flow.
 */
export const setMatterMemberRoleOp: FirmOperation<{ matterId: string; userId: string; role: string }> = {
  auth: "firm",
  kind: "general",
  action: "matter.member.set_role",
  target: "matter_members",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId)
    const userId = parseUid(data.userId)
    audit.target = `matter_members/${matterId}_${userId}`
    const role = explicitStaffRole(data.role)
    if (role === null) throw new HttpError(400, "invalid_role")
    const prior = await members().doc(matterMemberDocId(matterId, userId)).get()
    const priorHere = prior.exists && prior.get("firmId") === caller.firmId
    stampMembership(audit, {
      fromRole: priorHere ? storedRole(prior.data()) : null,
      toRole: role,
      fromActive: priorHere,
      toActive: true,
    })
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      audit.classification = matter.classification
      const ref = members().doc(matterMemberDocId(matterId, userId))
      const existing = await tx.get(ref)
      if (!existing.exists || existing.get("firmId") !== caller.firmId) {
        stampMembership(audit, { fromRole: null, toRole: role, fromActive: false, toActive: false })
        throw new HttpError(404, "member_not_found")
      }
      stampMembership(audit, { fromRole: storedRole(existing.data()), toRole: role, fromActive: true, toActive: true })
      const rows = await roster(tx, caller.firmId, matterId)
      const guarding = await guardingPartnerIds(tx, caller.firmId, rows)
      if (guarding.has(userId) && role !== "partner" && guarding.size <= 1) {
        throw new HttpError(409, "last_partner", "This matter must keep a partner.")
      }
      await audit.stage(tx, "allow", "member_role_set")
      tx.update(ref, { role })
    })
    audit.committed()
    return { matterId, userId, role }
  },
}
