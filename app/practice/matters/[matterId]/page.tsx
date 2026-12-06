"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

export default function MatterPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [call, setCall] = useState<LawyerCall | null>(null)

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d1/matter/getMatter", { matterId }).then((result) => {
      if (!cancelled) setCall(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth])

  const title =
    call?.ok && call.body && typeof call.body === "object" && typeof (call.body as { title?: unknown }).title === "string"
      ? (call.body as { title: string }).title
      : ""

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Matter</h1>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {title ? (
        <p className="text-sm" data-testid="matter-title">
          {title}
        </p>
      ) : null}
      {call && !call.ok ? <ApiOutcome step="getMatter" status={call.status} body={call.body} /> : null}
    </main>
  )
}
