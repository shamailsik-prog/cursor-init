"use client"

import { useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postNext, type LawyerCall } from "@/app/practice/calls"
import { documentIdOf } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { OcrPanel } from "@/app/practice/ocr-panel"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const CLASSIFICATIONS = ["public", "internal", "confidential", "privileged", "privileged-restricted"]

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export default function DocumentsPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [classification, setClassification] = useState("internal")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const documentId = call ? documentIdOf(call.body) ?? "" : ""

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = event.currentTarget.elements.namedItem("document")
    const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined
    if (!file) return
    setBusy(true)
    setCall(null)
    const contentBase64 = await fileToBase64(file)
    const result = await postNext(auth, "/api/d1/documents", {
      action: "ingest",
      actorId: auth.uid,
      firmId: auth.firmId,
      matterId,
      contentBase64,
      sourceChannel: "web",
      mimeType: file.type || "text/plain",
      classification,
    })
    setCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Documents</h1>
      <p className="text-sm">Uploads through the web channel. The file bytes are the ones you choose.</p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Document file
          <input name="document" type="file" required />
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
          Upload document
        </Button>
      </form>
      {call ? <ApiOutcome step="ingest" status={call.status} body={call.body} identifier={documentIdOf(call.body)} /> : null}
      {documentId ? (
        <p className="text-sm">
          Document id <span data-testid="document-id">{documentId}</span>
        </p>
      ) : null}
      {signedIn ? <OcrPanel auth={auth} matterId={matterId} documentId={documentId || undefined} /> : null}
    </main>
  )
}
