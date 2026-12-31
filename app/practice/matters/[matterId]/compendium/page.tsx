"use client"

import { useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Authority = {
  order: number
  citation: string
  court: string | null
  treatmentFlag: string | null
  extract: string | null
}

function downloadBase64(filename: string, mediaType: string, bytesBase64: string) {
  const binary = atob(bytesBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }))
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function MatterCompendiumPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [noteId, setNoteId] = useState("")
  const [generateCall, setGenerateCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [authorities, setAuthorities] = useState<Authority[]>([])
  const [busy, setBusy] = useState(false)

  async function onGenerate(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/compendium/generateCompendium", { matterId, noteId: noteId.trim() })
    setGenerateCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const items = (next.body as { authorities?: Authority[] }).authorities
      setAuthorities(Array.isArray(items) ? items : [])
    }
    setBusy(false)
  }

  async function onExport(format: "pdf" | "docx") {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d5/compendium/exportCompendium", {
      matterId,
      noteId: noteId.trim(),
      format,
    })
    setExportCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const rec = next.body as { filename?: unknown; mediaType?: unknown; bytesBase64?: unknown }
      if (typeof rec.filename === "string" && typeof rec.mediaType === "string" && typeof rec.bytesBase64 === "string") {
        downloadBase64(rec.filename, rec.mediaType, rec.bytesBase64)
      }
    }
    setBusy(false)
  }

  if (!ready) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl" data-testid="compendium-heading">
        Compendium
      </h1>
      <p className="text-sm text-muted-foreground">Download only. Not a filing and not sent to any court.</p>
      <form className="flex flex-col gap-3" onSubmit={onGenerate}>
        <label className="text-sm">
          Research note id
          <Input data-testid="compendium-note" value={noteId} onChange={(e) => setNoteId(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!signedIn || busy} data-testid="compendium-generate">
            Generate
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onExport("pdf")} data-testid="compendium-export-pdf">
            Download PDF
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onExport("docx")} data-testid="compendium-export-docx">
            Download DOCX
          </Button>
        </div>
      </form>
      <ol className="list-decimal pl-5 text-sm" data-testid="compendium-authorities">
        {authorities.map((row) => (
          <li key={`${row.order}-${row.citation}`}>
            {row.citation}
            {row.treatmentFlag ? ` [${row.treatmentFlag}]` : ""}
            {row.extract ? ` · ${row.extract}` : ""}
          </li>
        ))}
      </ol>
      {generateCall ? (
        <ApiOutcome
          step="generateCompendium"
          status={generateCall.status}
          body={generateCall.body}
          identifier={matterId}
        />
      ) : null}
      {exportCall ? (
        <ApiOutcome step="exportCompendium" status={exportCall.status} body={exportCall.body} identifier={matterId} />
      ) : null}
    </main>
  )
}
