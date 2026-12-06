import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { canonicalMatterMemberDocument, matterMemberDocId, readMatterDocument, type MatterDocument } from "@/platform/d1/matterDocument"
import { decide } from "@/platform/p5/permissionDecision"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { appendAudit } from "../../p5/audit"
import { isSafeDocId, parseRole, parseUid, type Data, type FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { seatMemberRefusal } from "./seat"

/**
 * Matter membership (B3-01, R2-06). A matter's partners, and the firm's founding partner, add or
 * remove members and set a member's firm role. The shared table's `matter.manage_members` row is
 * partner-only and matter-level (a member, cleared for the matter's label). The founding partner
 * recorded in `platform_onboarding/{uid}` may manage a matter in that firm without a membership
 * row, still cleared for its label, and still refused on a tombstone. That is the firm administrator
 * the alert ladder already names. It is not a new role.
 *
 * The assignee must be an active staff user of the same firm, cleared for the matter's current label.
 * The membership row carries that label, `matterId`, and the role on this matter. The role is not the
 * person's firm role and this module never calls setUserClaims. Removing or demoting the matter's last
 * partner is refused. A matter holds at most 100 members. Every change is an audit_log row in the
 * write's transaction.
 */

const MANAGE = "matter.manage_members"
const STAFF_ROLES: ReadonlySet<string> = new Set(["partner", "associate", "clerk", "intern"])
const MEMBER_SCAN_LIMIT = 100

const members = () => adminDb().collection("matter_members")
const matters = () => adminDb().collection("matters")
const users = () => adminDb().collection("users")
const onboarding = () => adminDb().collection("platform_onboarding")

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

async function firmAdmin(caller: Caller, read: (uid: string) => Promise<{ mark: DocumentData | undefined; user: DocumentData | undefined }>): Promise<boolean> {
  if (caller.role !== "partner") return false
  const { mark, user } = await read(caller.uid)
  if (!mark || mark.firmId !== caller.firmId) return false
  return user?.firmId === caller.firmId && user?.role === "partner" && user?.active === true
}

async function isFirmAdmin(caller: Caller): Promise<boolean> {
  return firmAdmin(caller, async (uid) => ({
    mark: (await onboarding().doc(uid).get()).data(),
    user: (await users().doc(uid).get()).data(),
  }))
}

async function firmAdminTx(tx: Transaction, caller: Caller): Promise<boolean> {
  return firmAdmin(caller, async (uid) => ({
    mark: (await tx.get(onboarding().doc(uid))).data(),
    user: (await tx.get(users().doc(uid))).data(),
  }))
}

/**
 * Partner member, or the founding partner when the table's only refusal is not-member.
 * A founding partner still needs clearance and a live matter: passing `isMember: true` into the
 * same row checks both, and a tombstone never takes this branch (the table says matter-deleted first).
 */
async function authorise(caller: Caller, matterId: string): Promise<MatterDocument> {
  const [matterSnap, tombSnap] = await Promise.all([
    matters().doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
  ])
  const matter = liveMatter(caller.firmId, matterId, matterSnap.data(), tombSnap.data())
  const memberSnap = await members().doc(matterMemberDocId(matterId, caller.uid)).get()
  const isMember = memberSnap.exists && memberSnap.get("firmId") === caller.firmId
  const view = { firmId: matter.firmId, classification: matter.classification, deleted: false }
  const decision = managementDecision(caller, view, isMember)
  if (decision.allow) {
    try {
      await requirePermission(caller, "matter.manage_members", matterId)
    } catch (err) {
      if (err instanceof HttpError && err.code === "cross_firm") throw new HttpError(404, "not_found")
      throw err
    }
    return matter
  }
  if (decision.reason === "not-member" && (await isFirmAdmin(caller))) {
    const asMember = managementDecision(caller, view, true)
    if (asMember.allow) {
      try {
        await appendAudit({
          firmId: caller.firmId,
          actorId: caller.uid,
          action: MANAGE,
          target: `matters/${matterId}`,
          classification: matter.classification,
          decision: "allow",
          reason: "firm_admin",
        })
      } catch {
        throw new HttpError(503, "audit_unavailable")
      }
      return matter
    }
  }
  try {
    await requirePermission(caller, "matter.manage_members", matterId)
  } catch (err) {
    if (err instanceof HttpError && err.code === "cross_firm") throw new HttpError(404, "not_found")
    throw err
  }
  throw refuseCode(decision.reason)
}

/** Re-reads the matter and the caller's authority inside the write transaction. */
async function assertStillManager(tx: Transaction, caller: Caller, matterId: string): Promise<MatterDocument> {
  const matterSnap = await tx.get(matters().doc(matterId))
  const tombSnap = await tx.get(adminDb().collection(MATTER_TOMBSTONES).doc(matterId))
  const matter = liveMatter(caller.firmId, matterId, matterSnap.data(), tombSnap.data())
  const memberSnap = await tx.get(members().doc(matterMemberDocId(matterId, caller.uid)))
  const isMember = memberSnap.exists && memberSnap.get("firmId") === caller.firmId
  const view = { firmId: matter.firmId, classification: matter.classification, deleted: false }
  const decision = managementDecision(caller, view, isMember)
  if (decision.allow) return matter
  if (decision.reason === "not-member" && (await firmAdminTx(tx, caller))) {
    const asMember = managementDecision(caller, view, true)
    if (asMember.allow) return matter
    throw refuseCode(asMember.reason)
  }
  throw refuseCode(decision.reason)
}

/**
 * Why this user cannot be seated. Cross-firm is its own refusal. Inactive, missing, or a
 * non-staff role is invalid_member. A clearance below the matter's label is assignee_clearance.
 */
function refuseAssignee(user: DocumentData | undefined, firmId: string, classification: Classification): void {
  if (!user) throw new HttpError(400, "invalid_member", "That person is not an active member of this firm.")
  if (user.firmId !== firmId) throw new HttpError(403, "cross_firm", "That person is not in this firm.")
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

function isMatterPartner(data: DocumentData | undefined): boolean {
  return data?.role === "partner"
}

/** Same-firm membership rows. Over the scan limit, fail closed. Add uses its own cap check. */
async function roster(tx: Transaction, firmId: string, matterId: string) {
  const snap = await tx.get(members().where("matterId", "==", matterId).limit(MEMBER_SCAN_LIMIT + 1))
  if (snap.size > MEMBER_SCAN_LIMIT) throw new HttpError(409, "matter_members_over_limit")
  return snap.docs.filter((d) => d.get("firmId") === firmId)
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
 * The same manager gate as add and remove, then a read for a member who is not a partner.
 * A non-member who is not the founding partner is refused here, before any roster read.
 */
async function listAccess(caller: Caller, matterId: string): Promise<{ matter: MatterDocument; canManage: boolean }> {
  const [matterSnap, tombSnap] = await Promise.all([
    matters().doc(matterId).get(),
    adminDb().collection(MATTER_TOMBSTONES).doc(matterId).get(),
  ])
  const matter = liveMatter(caller.firmId, matterId, matterSnap.data(), tombSnap.data())
  const memberSnap = await members().doc(matterMemberDocId(matterId, caller.uid)).get()
  const isMember = memberSnap.exists && memberSnap.get("firmId") === caller.firmId
  const view = { firmId: matter.firmId, classification: matter.classification, deleted: false }
  const decision = managementDecision(caller, view, isMember)
  const founder = decision.reason === "not-member" && (await isFirmAdmin(caller)) && managementDecision(caller, view, true).allow
  if (decision.allow || founder) {
    await authorise(caller, matterId)
    return { matter, canManage: true }
  }
  if (decision.reason === "role-not-permitted" || decision.reason === "partner-only") {
    try {
      await requirePermission(caller, "matter.read", matterId)
    } catch (err) {
      if (err instanceof HttpError && err.code === "cross_firm") throw new HttpError(404, "not_found")
      throw err
    }
    return { matter, canManage: false }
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
 * listMatterMembers(?matterId=) → the roster. A partner member, or the founding partner, manages it.
 * Any other cleared member may read it. Every other non-member is refused, same as add and remove.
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
    const { matter, canManage } = await listAccess(caller, matterId)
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
    await audit.allow()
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
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    const result = await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      const userSnap = await tx.get(users().doc(userId))
      refuseAssignee(userSnap.data(), caller.firmId, matter.classification)
      const seated = await tx.get(members().where("matterId", "==", matterId).limit(MEMBER_SCAN_LIMIT + 1))
      const sameFirm = seated.docs.filter((d) => d.get("firmId") === caller.firmId)
      if (sameFirm.length >= MEMBER_SCAN_LIMIT) {
        throw new HttpError(409, "matter_members_limit_reached", "This matter already has 100 members.")
      }
      const ref = members().doc(matterMemberDocId(matterId, userId))
      if ((await tx.get(ref)).exists) throw new HttpError(409, "already_member")
      const role = requestedRole ?? staffRoleOf(userSnap.data())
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
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      audit.classification = matter.classification
      const ref = members().doc(matterMemberDocId(matterId, userId))
      const existing = await tx.get(ref)
      if (!existing.exists || existing.get("firmId") !== caller.firmId) throw new HttpError(404, "member_not_found")
      const rows = await roster(tx, caller.firmId, matterId)
      const partners = rows.filter((d) => isMatterPartner(d.data()))
      if (isMatterPartner(existing.data()) && partners.length <= 1) {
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
    const granted = await authorise(caller, matterId)
    audit.classification = granted.classification
    await adminDb().runTransaction(async (tx) => {
      const matter = await assertStillManager(tx, caller, matterId)
      audit.classification = matter.classification
      const ref = members().doc(matterMemberDocId(matterId, userId))
      const existing = await tx.get(ref)
      if (!existing.exists || existing.get("firmId") !== caller.firmId) throw new HttpError(404, "member_not_found")
      const rows = await roster(tx, caller.firmId, matterId)
      const partners = rows.filter((d) => isMatterPartner(d.data()))
      if (isMatterPartner(existing.data()) && role !== "partner" && partners.length <= 1) {
        throw new HttpError(409, "last_partner", "This matter must keep a partner.")
      }
      await audit.stage(tx, "allow", "member_role_set")
      tx.update(ref, { role })
    })
    audit.committed()
    return { matterId, userId, role }
  },
}
