"use client"

import Link from "next/link"
import { Suspense, useState, type FormEvent } from "react"
import { useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

function ConflictForm() {
  const params = useSearchParams()
  const { auth, ready, signedIn } = useLawyerAuth()
  const [clientId, setClientId] = useState(params.get("clientId") ?? "")
  const [opposingName, setOpposingName] = useState("")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const result =
    call?.body && typeof call.body === "object" ? (call.body as { checkId?: string; result?: string; hitCount?: number }) : {}
  const cleared = call?.ok === true && result.result === "CLEAR" && typeof result.checkId === "string"

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const next = await postFunction(auth, "/api/d1/conflict/runConflictCheck", {
      client: { clientId: clientId.trim() },
      opposingParties: [{ name: opposingName.trim() }],
    })
    setCall(next)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl">Conflict check</h1>
      <p className="text-sm">Runs the Functions conflict check. The Next conflict_check action stays off.</p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Client id
          <Input value={clientId} onChange={(event) => setClientId(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Opposing party name
          <Input value={opposingName} onChange={(event) => setOpposingName(event.target.value)} required />
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Run conflict check
        </Button>
      </form>
      {call ? (
        <ApiOutcome step="runConflictCheck" status={call.status} body={call.body} blocked={call.ok && result.result !== "CLEAR"} />
      ) : null}
      {call?.ok && typeof result.result === "string" ? (
        <p className="text-sm">
          Result <span data-testid="conflict-result">{result.result}</span>
          {typeof result.hitCount === "number" ? ` · hits ${result.hitCount}` : ""}
        </p>
      ) : null}
      {typeof result.checkId === "string" ? (
        <p className="text-sm">
          Check id <span data-testid="conflict-check-id">{result.checkId}</span>
        </p>
      ) : null}
      {cleared ? (
        <Link
          href={`/practice/matters/open?conflictCheckId=${encodeURIComponent(result.checkId!)}&clientId=${encodeURIComponent(clientId.trim())}`}
        >
          Open a matter from this check
        </Link>
      ) : null}
    </main>
  )
}

export default function ConflictPage() {
  return (
    <Suspense fallback={<p className="text-sm">Loading conflict check…</p>}>
      <ConflictForm />
    </Suspense>
  )
}
