"use client"

import { Suspense, useState, type FormEvent } from "react"
import { useParams, useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postNext, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const CLASSIFICATIONS = ["public", "internal", "confidential", "privileged", "privileged-restricted"]

function FilingForm({ matterId }: { matterId: string }) {
  const params = useSearchParams()
  const { auth, ready, signedIn } = useLawyerAuth()
  const [draftId, setDraftId] = useState(params.get("draftId") ?? "")
  const [classification, setClassification] = useState("internal")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const packageId =
    call?.ok &&
    call.body &&
    typeof call.body === "object" &&
    typeof (call.body as { result?: { filingPackage?: { id?: unknown } } }).result?.filingPackage?.id === "string"
      ? (call.body as { result: { filingPackage: { id: string } } }).result.filingPackage.id
      : ""

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const result = await postNext(auth, "/api/d4/filings", {
      action: "create_package",
      actorId: auth.uid,
      matterId,
      draftId: draftId.trim(),
      classification,
      citedJudgmentIds: [],
      temporalCitations: [],
    })
    setCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Filing package</h1>
      <p className="text-sm">Creates a package from a Functions draft that a partner has gated and approved.</p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Draft id
          <Input value={draftId} onChange={(event) => setDraftId(event.target.value)} required />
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
          Create filing package
        </Button>
      </form>
      {call ? <ApiOutcome step="create_package" status={call.status} body={call.body} /> : null}
      {packageId ? (
        <p className="text-sm">
          Package id <span data-testid="package-id">{packageId}</span>
        </p>
      ) : null}
    </main>
  )
}

export default function FilingPage() {
  const params = useParams<{ matterId: string }>()
  return (
    <Suspense fallback={<p className="text-sm">Loading filing package…</p>}>
      <FilingForm matterId={params.matterId} />
    </Suspense>
  )
}
