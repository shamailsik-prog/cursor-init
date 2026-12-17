"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { judgeStep, savedDraftIdOf } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { GenerateDraftForm } from "@/app/practice/generate-draft-form"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type DraftRead = { title?: string; body?: string; version?: number; draftId?: string }

function DraftEditorScreen() {
  const params = useParams<{ matterId: string; draftId: string }>()
  const { matterId, draftId } = params
  const { auth, ready, signedIn } = useLawyerAuth()
  const [loaded, setLoaded] = useState<LawyerCall | null>(null)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [baseVersion, setBaseVersion] = useState<number | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !draftId || !auth.uid) return
    let cancelled = false
    void getFunction({ idToken: null, firmId: auth.firmId, uid: auth.uid }, "/api/d4/drafting/getDraft", { draftId }).then(
      (result) => {
        if (cancelled) return
        setLoaded(result)
        if (!result.ok || !result.body || typeof result.body !== "object") return
        const draft = result.body as DraftRead
        setTitle(typeof draft.title === "string" ? draft.title : "")
        setBody(typeof draft.body === "string" ? draft.body : "")
        setBaseVersion(typeof draft.version === "number" ? draft.version : null)
      }
    )
    return () => {
      cancelled = true
    }
  }, [signedIn, draftId, auth.uid, auth.firmId])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (baseVersion === null) return
    setBusy(true)
    setCall(null)
    const result = await postFunction(auth, "/api/d4/drafting/saveDraftVersion", {
      draftId,
      baseVersion,
      title: title.trim(),
      body,
    })
    setCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const saved = (result.body as { draft?: { currentVersion?: number } }).draft
      if (typeof saved?.currentVersion === "number") setBaseVersion(saved.currentVersion)
    }
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Edit draft</h1>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {loaded &&
      judgeStep({ status: loaded.status, body: loaded.body, identifier: baseVersion !== null ? "draft" : null }).kind ===
        "failure" ? (
        <ApiOutcome
          step="getDraft"
          status={loaded.status}
          body={loaded.body}
          identifier={baseVersion !== null ? "draft" : null}
        />
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Draft title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Draft body
          <textarea className="min-h-32 border px-2 py-1 text-sm" value={body} onChange={(event) => setBody(event.target.value)} required />
        </label>
        <Button type="submit" disabled={!signedIn || busy || baseVersion === null}>
          Save new version
        </Button>
      </form>
      {call ? (
        <ApiOutcome step="saveDraftVersion" status={call.status} body={call.body} identifier={savedDraftIdOf(call.body)} />
      ) : null}
      <GenerateDraftForm
        auth={auth}
        matterId={matterId}
        signedIn={signedIn}
        draftId={draftId}
        baseVersion={baseVersion}
        onGenerated={(generated) => {
          setTitle(generated.title)
          setBody(generated.body)
          setBaseVersion(generated.version)
        }}
      />
      <Link href={`/practice/matters/${matterId}/drafts/${draftId}/gate`}>Citation gate</Link>
    </main>
  )
}

export default function DraftEditorPage() {
  const { auth } = useLawyerAuth()
  return <DraftEditorScreen key={auth.uid || "signed-out"} />
}
