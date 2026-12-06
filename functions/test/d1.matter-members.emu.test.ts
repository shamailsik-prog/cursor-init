import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { matterMemberDocId } from "@/platform/d1/matterDocument"
import { adminAuth, adminDb } from "../src/admin"
import { EMULATORS, mintIdToken, uniq } from "./emu"
import { apiErrorOf, expectKind, viaApi } from "./api"

for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]

/**
 * B3-01 / R2-06 / R2-04. A matter's partner, or the firm's founding partner, seats and removes
 * members through the API. The assignee must be an active same-firm staff user cleared for the
 * matter's label. The last active partner member stays. Every change writes an audit_log row.
 */

type Matter = { matterId: string }
type Check = { checkId: string; result: string; decision: string }
type MemberBody = { matterId: string; userId: string; role: string | null; classification: string }
type Listed = {
  matterId: string
  canManage: boolean
  members: Array<{ userId: string; role: string | null; active: boolean }>
}

const registerClient = viaApi<{ clientId: string }>("registerClient")
const runCheck = viaApi<Check>("runConflictCheck")
const openMatter = viaApi<Matter>("openMatter")
const addMember = viaApi<MemberBody>("addMatterMember")
const removeMember = viaApi<{ matterId: string; userId: string }>("removeMatterMember")
const setRole = viaApi<{ matterId: string; userId: string; role: string }>("setMatterMemberRole")
const listMembers = viaApi<Listed>("listMatterMembers")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })

let mobileSeq = 0
const nextMobile = () => `0303${String(5000000 + ++mobileSeq)}`

async function setup(classification = "internal") {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", clientPrefix: "SKD", matterPrefix: "NHS" })
  const partner = await mintIdToken(claims(firmId, "partner"))
  const client = await registerClient({
    token: partner.token,
    data: { firmId, name: "Tariq Zarvani", type: "individual", primaryMobile: nextMobile(), classification: "internal" },
  } as never)
  const check = await runCheck({
    token: partner.token,
    data: { firmId, client: { clientId: client.clientId }, opposingParties: [{ name: "Haris Qalbani" }] },
  } as never)
  expect(check).toMatchObject({ result: "CLEAR", decision: "cleared" })
  const opened = await openMatter({
    token: partner.token,
    data: { firmId, conflictCheckId: check.checkId, title: "Recovery suit", classification },
  } as never)
  return { firmId, partner, matterId: opened.matterId }
}

const add = (token: string, firmId: string, matterId: string, userId: string) =>
  addMember({ token, data: { firmId, matterId, userId } } as never)

async function audits(target: string, action: string) {
  const snap = await adminDb().collection("audit_log").where("target", "==", target).get()
  return snap.docs.map((d) => d.data()).filter((row) => row.action === action)
}

describe.skipIf(!EMULATORS)("matter members", () => {
  it("a partner adds a cleared same-firm partner, lists them, and cannot remove the last partner", async () => {
    const { firmId, partner, matterId } = await setup()
    const second = await mintIdToken(claims(firmId, "partner"))
    const seated = await add(partner.token, firmId, matterId, second.uid)
    expect(seated).toMatchObject({ matterId, userId: second.uid, role: "partner", classification: "internal" })

    const row = (await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, second.uid)).get()).data()
    expect(row).toMatchObject({
      firmId,
      matterId,
      userId: second.uid,
      addedBy: partner.uid,
      classification: "internal",
      role: "partner",
    })
    expect(row?.createdAt).toBeInstanceOf(Timestamp)

    const listed = await listMembers({ token: partner.token, data: { firmId, matterId } } as never)
    expect(listed.canManage).toBe(true)
    expect(listed.members.map((m) => m.userId).sort()).toEqual([partner.uid, second.uid].sort())
    expect(listed.members.find((m) => m.userId === second.uid)).toMatchObject({ role: "partner", active: true })

    const allow = await audits(`matter_members/${matterId}_${second.uid}`, "matter.member.add")
    expect(allow).toEqual([
      expect.objectContaining({ decision: "allow", reason: "member_added", firmId, actorId: partner.uid, classification: "internal" }),
    ])

    await removeMember({ token: partner.token, data: { firmId, matterId, userId: partner.uid } } as never)
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, partner.uid)).get()).exists).toBe(false)
    const removed = await audits(`matter_members/${matterId}_${partner.uid}`, "matter.member.remove")
    expect(removed).toEqual([
      expect.objectContaining({ decision: "allow", reason: "member_removed", firmId, actorId: partner.uid }),
    ])

    const last = await apiErrorOf(removeMember({ token: second.token, data: { firmId, matterId, userId: second.uid } } as never))
    expectKind(last, "failed-precondition", "last_partner")
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, second.uid)).get()).exists).toBe(true)
    const denied = await audits(`matter_members/${matterId}_${second.uid}`, "matter.member.remove")
    expect(denied).toEqual([expect.objectContaining({ decision: "deny", reason: "last_partner" })])
  }, 30_000)

  it("refuses an associate member, an intern member, a cross-firm user, an inactive user, and an uncleared user", async () => {
    const { firmId, partner, matterId } = await setup("confidential")
    const associate = await mintIdToken(claims(firmId, "associate"))
    const intern = await mintIdToken(claims(firmId, "intern"))
    await add(partner.token, firmId, matterId, associate.uid)
    await add(partner.token, firmId, matterId, intern.uid)

    const outsider = await mintIdToken(claims(uniq("other"), "associate"))
    const inactive = await mintIdToken(claims(firmId, "clerk"))
    await adminDb().collection("users").doc(inactive.uid).update({ active: false })
    const uncleared = await mintIdToken(claims(firmId, "associate", "internal"))

    const associateTry = await apiErrorOf(add(associate.token, firmId, matterId, uncleared.uid))
    expectKind(associateTry, "permission-denied", "role_not_permitted")
    const internTry = await apiErrorOf(add(intern.token, firmId, matterId, uncleared.uid))
    expectKind(internTry, "permission-denied", "role_not_permitted")
    const cross = await apiErrorOf(add(partner.token, firmId, matterId, outsider.uid))
    expectKind(cross, "permission-denied", "cross_firm")
    const inactiveTry = await apiErrorOf(add(partner.token, firmId, matterId, inactive.uid))
    expectKind(inactiveTry, "invalid-argument", "invalid_member")
    const low = await apiErrorOf(add(partner.token, firmId, matterId, uncleared.uid))
    expectKind(low, "permission-denied", "assignee_clearance")

    for (const uid of [outsider.uid, inactive.uid, uncleared.uid]) {
      expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, uid)).get()).exists).toBe(false)
    }
    const crossAudit = await audits(`matter_members/${matterId}_${outsider.uid}`, "matter.member.add")
    expect(crossAudit).toEqual([expect.objectContaining({ decision: "deny", reason: "cross_firm" })])
    const clearanceAudit = await audits(`matter_members/${matterId}_${uncleared.uid}`, "matter.member.add")
    expect(clearanceAudit.filter((row) => row.reason === "assignee_clearance")).toEqual([
      expect.objectContaining({ decision: "deny", reason: "assignee_clearance" }),
    ])
  }, 30_000)

  it("admits the founding partner who is not a member, and refuses a partner who is neither", async () => {
    const { firmId, partner, matterId } = await setup()
    const founder = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("platform_onboarding").doc(founder.uid).set({ firmId })
    const stranger = await mintIdToken(claims(firmId, "partner"))
    const outsider = await mintIdToken(claims(firmId, "associate"))
    const clerk = await mintIdToken(claims(firmId, "clerk"))

    const hidden = await apiErrorOf(listMembers({ token: stranger.token, data: { firmId, matterId } } as never))
    expectKind(hidden, "permission-denied", "not_member")
    const outsiderList = await apiErrorOf(listMembers({ token: outsider.token, data: { firmId, matterId } } as never))
    expectKind(outsiderList, "permission-denied", "not_member")
    const visible = await listMembers({ token: founder.token, data: { firmId, matterId } } as never)
    expect(visible.canManage).toBe(true)
    expect(visible.members.some((member) => member.userId === partner.uid && member.role === "partner")).toBe(true)

    const refused = await apiErrorOf(add(stranger.token, firmId, matterId, clerk.uid))
    expectKind(refused, "permission-denied", "not_member")
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, clerk.uid)).get()).exists).toBe(false)

    const seated = await add(founder.token, firmId, matterId, clerk.uid)
    expect(seated).toMatchObject({ matterId, userId: clerk.uid, role: "clerk" })
    const row = (await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, clerk.uid)).get()).data()
    expect(row?.addedBy).toBe(founder.uid)
    const adminAudit = await audits(`matters/${matterId}`, "matter.manage_members")
    expect(adminAudit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ decision: "allow", reason: "firm_admin", actorId: founder.uid, firmId }),
      ]),
    )
  }, 30_000)

  it("keeps a demotion on matter A off the firm claims and off matter B", async () => {
    const { firmId, partner, matterId } = await setup()
    const other = await mintIdToken(claims(firmId, "partner"))
    const secondClient = await registerClient({
      token: partner.token,
      data: { firmId, name: "Second Client", type: "individual", primaryMobile: nextMobile(), classification: "internal" },
    } as never)
    const secondCheck = await runCheck({
      token: partner.token,
      data: { firmId, client: { clientId: secondClient.clientId }, opposingParties: [{ name: "Other Party" }] },
    } as never)
    expect(secondCheck.result).toBe("CLEAR")
    const matterB = (
      await openMatter({
        token: partner.token,
        data: { firmId, conflictCheckId: secondCheck.checkId, title: "Second suit", classification: "internal" },
      } as never)
    ).matterId

    const only = await apiErrorOf(
      setRole({ token: partner.token, data: { firmId, matterId, userId: partner.uid, role: "associate" } } as never),
    )
    expectKind(only, "failed-precondition", "last_partner")
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, partner.uid)).get()).get("role")).toBe("partner")

    await add(partner.token, firmId, matterId, other.uid)
    await add(partner.token, firmId, matterB, other.uid)
    const changed = await setRole({
      token: partner.token,
      data: { firmId, matterId, userId: other.uid, role: "associate" },
    } as never)
    expect(changed).toMatchObject({ matterId, userId: other.uid, role: "associate" })
    expect((await adminDb().collection("users").doc(other.uid).get()).get("role")).toBe("partner")
    expect((await adminAuth().getUser(other.uid)).customClaims).toMatchObject({ role: "partner", firmId })
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, other.uid)).get()).get("role")).toBe("associate")
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterB, other.uid)).get()).get("role")).toBe("partner")
    const allow = await audits(`matter_members/${matterId}_${other.uid}`, "matter.member.set_role")
    expect(allow).toEqual([expect.objectContaining({ decision: "allow", reason: "member_role_set", firmId })])
  }, 60_000)

  it("refuses the 101st member and still lists, removes, and sets a role at 100", async () => {
    const { firmId, partner, matterId } = await setup()
    const batch = adminDb().batch()
    const fillers: string[] = []
    for (let i = 0; i < 99; i++) {
      const userId = `f${String(i).padStart(2, "0")}${matterId}`
      fillers.push(userId)
      batch.set(adminDb().collection("matter_members").doc(matterMemberDocId(matterId, userId)), {
        firmId,
        matterId,
        userId,
        addedBy: partner.uid,
        classification: "internal",
        role: "clerk",
        createdAt: FieldValue.serverTimestamp(),
      })
    }
    await batch.commit()

    const listed = await listMembers({ token: partner.token, data: { firmId, matterId } } as never)
    expect(listed.members).toHaveLength(100)
    expect(listed.canManage).toBe(true)

    const changed = await setRole({
      token: partner.token,
      data: { firmId, matterId, userId: fillers[0], role: "associate" },
    } as never)
    expect(changed).toMatchObject({ matterId, userId: fillers[0], role: "associate" })

    const extra = await mintIdToken(claims(firmId, "associate"))
    const refused = await apiErrorOf(add(partner.token, firmId, matterId, extra.uid))
    expectKind(refused, "failed-precondition", "matter_members_limit_reached")
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, extra.uid)).get()).exists).toBe(false)

    await removeMember({ token: partner.token, data: { firmId, matterId, userId: fillers[1] } } as never)
    expect((await adminDb().collection("matter_members").doc(matterMemberDocId(matterId, fillers[1]!)).get()).exists).toBe(false)
  }, 60_000)
})
