"use client"

import Link from "next/link"
import { Suspense, useState, type FormEvent } from "react"
import { useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const CLASSIFICATIONS = ["public", "internal", "confidential", "privileged", "privileged-restricted"]

function OpenMatterForm() {
  const params = useSearchParams()
  const { auth, ready, signedIn } = useLawyerAuth()
  const [conflictCheckId, setConflictCheckId] = useState(params.get("conflictCheckId") ?? "")
  const [title, setTitle] = useState("")
  const [courtId, setCourtId] = useState("SHC")
  const [classification, setClassification] = useState("internal")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const matterId =
    call?.ok && call.body && typeof call.body === "object" && typeof (call.body as { matterId?: unknown }).matterId === "string"
      ? (call.body as { matterId: string }).matterId
      : ""

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const body: Record<string, unknown> = {
      conflictCheckId: conflictCheckId.trim(),
      title: title.trim(),
      classification,
    }
    if (courtId.trim()) body.courtId = courtId.trim()
    const result = await postFunction(auth, "/api/d1/matter/openMatter", body)
    setCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl">Open matter</h1>
      <p className="text-sm">Opens the matter through Functions. The Next matter create action stays off.</p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Conflict check id
          <Input value={conflictCheckId} onChange={(event) => setConflictCheckId(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Matter title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Court id
          <Input value={courtId} onChange={(event) => setCourtId(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Classification
          <select className="h-8 border px-2" value={classification} onChange={(event) => setClassification(event.target.value)}>
            {CLASSIFICATIONS.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Open matter
        </Button>
      </form>
      {call ? <ApiOutcome step="openMatter" status={call.status} body={call.body} /> : null}
      {matterId ? (
        <p className="text-sm">
          Matter id <span data-testid="matter-id">{matterId}</span>
        </p>
      ) : null}
      {matterId ? <Link href={`/practice/matters/${matterId}`}>Open the matter</Link> : null}
    </main>
  )
}

export default function OpenMatterPage() {
  return (
    <Suspense fallback={<p className="text-sm">Loading open matter…</p>}>
      <OpenMatterForm />
    </Suspense>
  )
}
