"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Authority = {
  order: number
  citation: string
  court: string | null
  decisionDate: string | null
  treatment: string
  treatmentFlag: string | null
  locator: string
  extract: string | null
  source: string
}

type Note = {
  proposition: string
  asAtDate: string | null
  settledPosition: string | null
  leadingAuthority: string | null
}

type Generated = {
  compendiumId: string
  version: number
  classification: string
  filed: boolean
  transmitted: boolean
  authorities: Authority[]
  note: Note
}

function asGenerated(body: unknown): Generated | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (typeof rec.compendiumId !== "string") return null
  return rec as unknown as Generated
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

export default function CompendiumPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [matterId, setMatterId] = useState("")
  const [noteId, setNoteId] = useState("")
  const [generateCall, setGenerateCall] = useState<LawyerCall | null>(null)
  const [getCall, setGetCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [shown, setShown] = useState<Generated | null>(null)
  const [busy, setBusy] = useState(false)

  async function onGenerate(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/compendium/generateCompendium", {
      matterId: matterId.trim(),
      noteId: noteId.trim(),
    })
    setGenerateCall(next)
    if (next.ok) setShown(asGenerated(next.body))
    setBusy(false)
  }

  async function onGet() {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d5/compendium/getCompendium", {
      matterId: matterId.trim(),
      noteId: noteId.trim(),
    })
    setGetCall(next)
    if (next.ok) setShown(asGenerated(next.body))
    setBusy(false)
  }

  async function onExport(format: "pdf" | "docx") {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d5/compendium/exportCompendium", {
      matterId: matterId.trim(),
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
      <h1 className="font-heading text-2xl" data-testid="compendium-heading">
        Compendium
      </h1>
      <p className="text-sm text-muted-foreground">
        Assemble a court-usable research report from a Module 18 research note and pinned citations. Download only — this
        is not a filing and is not sent to any court.
      </p>
      {!signedIn ? <p className="text-sm">Sign in to generate a compendium.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={onGenerate}>
        <label className="text-sm">
          Matter id
          <Input data-testid="compendium-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} />
        </label>
        <label className="text-sm">
          Research note id
          <Input data-testid="compendium-note" value={noteId} onChange={(e) => setNoteId(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!signedIn || busy} data-testid="compendium-generate">
            Generate
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onGet()}>
            Open
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onExport("pdf")} data-testid="compendium-export-pdf">
            Download PDF
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onExport("docx")} data-testid="compendium-export-docx">
            Download DOCX
          </Button>
        </div>
      </form>
      {shown ? (
        <div className="flex flex-col gap-3" data-testid="compendium-view">
          <p className="text-sm">
            Version {shown.version} · {shown.classification}
            {shown.filed || shown.transmitted ? " · transmission blocked" : " · download only"}
          </p>
          <p className="text-sm">{shown.note.proposition}</p>
          <ol className="list-decimal pl-5 text-sm" data-testid="compendium-authorities">
            {shown.authorities.map((row) => (
              <li key={`${row.order}-${row.citation}`}>
                {row.citation}
                {row.treatmentFlag ? ` [${row.treatmentFlag}]` : ""} — {row.court ?? "court not in corpus"}
                {row.extract ? ` · ${row.extract}` : ""}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {generateCall ? (
        <ApiOutcome
          step="generateCompendium"
          status={generateCall.status}
          body={generateCall.body}
          identifier={shown?.compendiumId ?? null}
        />
      ) : null}
      {getCall ? (
        <ApiOutcome step="getCompendium" status={getCall.status} body={getCall.body} identifier={shown?.compendiumId ?? null} />
      ) : null}
      {exportCall ? (
        <ApiOutcome step="exportCompendium" status={exportCall.status} body={exportCall.body} identifier={shown?.compendiumId ?? null} />
      ) : null}
      <p className="text-sm">
        Research notes live on the{" "}
        <Link href="/practice/research" data-testid="compendium-research-link">
          Research
        </Link>{" "}
        shelf.
      </p>
    </main>
  )
}
