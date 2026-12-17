"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { listDocumentTypes } from "@/platform/d4/doctypes"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { draftIdOf, judgeStep } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { GenerateDraftForm } from "@/app/practice/generate-draft-form"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const CLASSIFICATIONS = ["public", "internal", "confidential", "privileged", "privileged-restricted"]
const TYPES = listDocumentTypes({})

type DraftItem = { draftId?: string; title?: string; status?: string; currentVersion?: number }

function DraftsScreen() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [documentTypeId, setDocumentTypeId] = useState("constitutional_petition_199")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [classification, setClassification] = useState("internal")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [list, setList] = useState<LawyerCall | null>(null)
  const [listTick, setListTick] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d4/drafting/listDrafts", { matterId, limit: 20 }).then((result) => {
      if (!cancelled) setList(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, call, listTick])

  const draftId = call ? draftIdOf(call.body) ?? "" : ""
  const listIdentifier =
    list?.body && typeof list.body === "object" && Array.isArray((list.body as { items?: unknown }).items) ? "list" : null
  const listJudged = list ? judgeStep({ status: list.status, body: list.body, identifier: listIdentifier }) : null
  const items =
    listIdentifier && list?.body && typeof list.body === "object"
      ? ((list.body as { items: DraftItem[] }).items)
      : []

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const result = await postFunction(auth, "/api/d4/drafting/createDraft", {
      matterId,
      documentTypeId,
      title: title.trim(),
      body,
      classification,
    })
    setCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Drafts</h1>
      <GenerateDraftForm auth={auth} matterId={matterId} signedIn={signedIn} onGenerated={() => setListTick((n) => n + 1)} />
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {list && listJudged?.kind === "failure" ? (
        <ApiOutcome step="listDrafts" status={list.status} body={list.body} identifier={listIdentifier} />
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {items.map((item) =>
            item.draftId ? (
              <li key={item.draftId}>
                <Link href={`/practice/matters/${matterId}/drafts/${item.draftId}`}>
                  Edit draft {item.title || item.draftId}
                </Link>
              </li>
            ) : null
          )}
        </ul>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Document type
          <select className="h-8 border px-2" value={documentTypeId} disabled={!signedIn} onChange={(event) => setDocumentTypeId(event.target.value)}>
            {TYPES.map((type) => (
              <option key={type.id} value={type.id}>
                {type.id}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Draft title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Draft body
          <textarea className="min-h-32 border px-2 py-1 text-sm" value={body} onChange={(event) => setBody(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Classification
          <select className="h-8 border px-2" value={classification} disabled={!signedIn} onChange={(event) => setClassification(event.target.value)}>
            {CLASSIFICATIONS.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Save draft
        </Button>
      </form>
      {call ? <ApiOutcome step="createDraft" status={call.status} body={call.body} identifier={draftIdOf(call.body)} /> : null}
      {draftId ? (
        <p className="text-sm">
          Draft id <span data-testid="draft-id">{draftId}</span>
        </p>
      ) : null}
      {draftId ? (
        <p className="flex flex-wrap gap-3 text-sm">
          <Link href={`/practice/matters/${matterId}/drafts/${draftId}`}>Edit draft</Link>
          <Link href={`/practice/matters/${matterId}/drafts/${draftId}/gate`}>Citation gate</Link>
        </p>
      ) : null}
    </main>
  )
}

export default function DraftsPage() {
  const { auth } = useLawyerAuth()
  return <DraftsScreen key={auth.uid || "signed-out"} />
}
