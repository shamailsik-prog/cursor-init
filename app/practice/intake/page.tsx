"use client"

import Link from "next/link"
import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const CLASSIFICATIONS = ["public", "internal", "confidential", "privileged", "privileged-restricted"]

export default function IntakePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [name, setName] = useState("")
  const [type, setType] = useState("individual")
  const [companyName, setCompanyName] = useState("")
  const [primaryMobile, setPrimaryMobile] = useState("")
  const [classification, setClassification] = useState("internal")
  const [email, setEmail] = useState("")
  const [cnic, setCnic] = useState("")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const clientId =
    call?.ok && call.body && typeof call.body === "object" && typeof (call.body as { clientId?: unknown }).clientId === "string"
      ? (call.body as { clientId: string }).clientId
      : ""

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const body: Record<string, unknown> = {
      name,
      type,
      primaryMobile,
      classification,
    }
    if (type === "company") body.companyName = companyName
    if (email.trim()) body.email = email.trim()
    if (cnic.trim()) body.cnic = cnic.trim()
    const result = await postFunction(auth, "/api/d1/client/registerClient", body)
    setCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl">Client intake</h1>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Client name
          <Input value={name} onChange={(event) => setName(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Client type
          <select className="h-8 border px-2" value={type} onChange={(event) => setType(event.target.value)}>
            <option value="individual">individual</option>
            <option value="company">company</option>
            <option value="government">government</option>
          </select>
        </label>
        {type === "company" ? (
          <label className="flex flex-col gap-1 text-sm">
            Company name
            <Input value={companyName} onChange={(event) => setCompanyName(event.target.value)} required />
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          Primary mobile
          <Input value={primaryMobile} onChange={(event) => setPrimaryMobile(event.target.value)} required placeholder="03XXXXXXXXX" />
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
        <label className="flex flex-col gap-1 text-sm">
          Email
          <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          CNIC
          <Input value={cnic} onChange={(event) => setCnic(event.target.value)} />
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Register client
        </Button>
      </form>
      {call ? <ApiOutcome step="registerClient" status={call.status} body={call.body} /> : null}
      {clientId ? (
        <p className="text-sm">
          Client id <span data-testid="client-id">{clientId}</span>
        </p>
      ) : null}
      {clientId ? (
        <Link href={`/practice/conflicts?clientId=${encodeURIComponent(clientId)}`}>Check this client for conflicts</Link>
      ) : null}
    </main>
  )
}
