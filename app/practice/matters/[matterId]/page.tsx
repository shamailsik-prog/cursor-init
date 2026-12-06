"use client"

import { useCallback, useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, readCode, type LawyerCall } from "@/app/practice/calls"
import { judgeStep, matterIdOf } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const STAFF_ROLES = ["partner", "associate", "clerk", "intern"] as const

const REFUSAL: Record<string, string> = {
  assignee_clearance: "That person is not cleared for this matter's label.",
  user_not_found: "That person was not found.",
  invalid_member: "That person is not an active member of this firm.",
  last_partner: "This matter must keep a partner.",
  role_not_permitted: "Only a partner who is a member of this matter can change members.",
  not_member: "Only a partner who is a member of this matter can change members.",
  already_member: "That person is already a member of this matter.",
  member_not_found: "That person is not a member of this matter.",
  self_assignment_forbidden: "You cannot add yourself to a matter.",
  self_change_forbidden: "You cannot change your own role.",
  matter_members_limit_reached: "This matter already has 100 members.",
  matter_deleted: "This matter has been deleted.",
  invalid_role: "Choose a staff role.",
}

type MemberRow = {
  userId: string
  role: string | null
  active: boolean
}

function membersOf(body: unknown): { canManage: boolean; members: MemberRow[] } | null {
  if (!body || typeof body !== "object") return null
  const record = body as { canManage?: unknown; members?: unknown }
  if (!Array.isArray(record.members)) return null
  const members: MemberRow[] = []
  for (const row of record.members) {
    if (!row || typeof row !== "object") continue
    const item = row as { userId?: unknown; role?: unknown; active?: unknown }
    if (typeof item.userId !== "string" || item.userId === "") continue
    members.push({
      userId: item.userId,
      role: typeof item.role === "string" ? item.role : null,
      active: item.active === true,
    })
  }
  return { canManage: record.canManage === true, members }
}

export default function MatterPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [members, setMembers] = useState<MemberRow[]>([])
  const [canManage, setCanManage] = useState(false)
  const [rosterReady, setRosterReady] = useState(false)
  const [userId, setUserId] = useState("")
  const [role, setRole] = useState<(typeof STAFF_ROLES)[number]>("associate")
  const [memberCall, setMemberCall] = useState<LawyerCall | null>(null)
  const [memberStep, setMemberStep] = useState("addMatterMember")
  const [busy, setBusy] = useState(false)

  const applyMembers = useCallback((result: LawyerCall) => {
    const parsed = result.ok ? membersOf(result.body) : null
    if (parsed) {
      setMembers(parsed.members)
      setCanManage(parsed.canManage)
      setRosterReady(true)
    } else {
      setRosterReady(false)
    }
  }, [])

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d1/matter/getMatter", { matterId }).then((result) => {
      if (!cancelled) setCall(result)
    })
    void getFunction(auth, "/api/d1/matter/listMatterMembers", { matterId }).then((result) => {
      if (!cancelled) applyMembers(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, applyMembers])

  const title =
    call?.body && typeof call.body === "object" && typeof (call.body as { title?: unknown }).title === "string"
      ? (call.body as { title: string }).title
      : ""
  const matterMarker = title || matterIdOf(call?.body ?? null)
  const matterJudged = call ? judgeStep({ status: call.status, body: call.body, identifier: matterMarker }) : null
  const refusal = memberCall && !memberCall.ok ? REFUSAL[readCode(memberCall.body)] : undefined

  async function changeMember(
    event: { preventDefault(): void },
    step: "addMatterMember" | "removeMatterMember" | "setMatterMemberRole",
  ) {
    event.preventDefault()
    const id = userId.trim()
    if (!id) return
    setBusy(true)
    setMemberStep(step)
    setMemberCall(null)
    const path =
      step === "addMatterMember"
        ? "/api/d1/matter/addMatterMember"
        : step === "removeMatterMember"
          ? "/api/d1/matter/removeMatterMember"
          : "/api/d1/matter/setMatterMemberRole"
    const body: Record<string, unknown> = { matterId, userId: id }
    if (step === "addMatterMember" || step === "setMatterMemberRole") body.role = role
    const result = await postFunction(auth, path, body)
    setMemberCall(result)
    if (result.ok) applyMembers(await getFunction(auth, "/api/d1/matter/listMatterMembers", { matterId }))
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Matter</h1>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {matterJudged?.kind !== "failure" && title ? (
        <p className="text-sm" data-testid="matter-title">
          {title}
        </p>
      ) : null}
      {call && matterJudged?.kind === "failure" ? (
        <ApiOutcome step="getMatter" status={call.status} body={call.body} identifier={matterMarker || null} />
      ) : null}
      <section className="flex flex-col gap-3 border p-3" data-testid="matter-members">
        <h2 className="font-heading text-lg">Members</h2>
        {rosterReady && members.length === 0 ? <p className="text-sm">No members yet.</p> : null}
        {members.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {members.map((member) => (
              <li key={member.userId} data-testid="matter-member">
                <span>{member.userId}</span>
                {" · "}
                <span data-testid={`member-role-${member.userId}`}>{member.role ?? "unknown"}</span>
                {member.active ? "" : " · inactive"}
              </li>
            ))}
          </ul>
        ) : null}
        {canManage ? (
          <form className="flex flex-col gap-3" onSubmit={(event) => void changeMember(event, "addMatterMember")}>
            <label className="flex flex-col gap-1 text-sm">
              Member user id
              <Input value={userId} onChange={(event) => setUserId(event.target.value)} required />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Member role
              <select className="h-8 border px-2" value={role} onChange={(event) => setRole(event.target.value as (typeof STAFF_ROLES)[number])}>
                {STAFF_ROLES.map((staffRole) => (
                  <option key={staffRole} value={staffRole}>
                    {staffRole}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!signedIn || busy || userId.trim() === ""}>
                Add member
              </Button>
              <Button type="button" disabled={!signedIn || busy || userId.trim() === ""} onClick={(event) => void changeMember(event, "removeMatterMember")}>
                Remove member
              </Button>
              <Button type="button" disabled={!signedIn || busy || userId.trim() === ""} onClick={(event) => void changeMember(event, "setMatterMemberRole")}>
                Set role
              </Button>
            </div>
          </form>
        ) : null}
        {refusal ? (
          <p className="text-sm text-destructive" data-testid="member-message">
            {refusal}
          </p>
        ) : null}
        {memberCall ? (
          <ApiOutcome step={memberStep} status={memberCall.status} body={memberCall.body} identifier={matterIdOf(memberCall.body)} />
        ) : null}
      </section>
    </main>
  )
}
