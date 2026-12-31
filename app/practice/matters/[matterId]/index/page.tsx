"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { postFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Candidate = {
  kind: "document" | "draft"
  id: string
  title: string
  classification: string
  vaultHref: string
}

type IndexRow = Candidate & {
  annexure: string
  startPage: number
  endPage: number
  pageCount: number
  estimated: boolean
  confirmed: boolean
  blankBefore: number
}

type Selection = Candidate & { pageCount: string; confirmed: boolean }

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

export default function MatterIndexPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [oddAnnexureStart, setOddAnnexureStart] = useState(true)
  const [asFinal, setAsFinal] = useState(false)
  const [selections, setSelections] = useState<Selection[]>([])
  const [rows, setRows] = useState<IndexRow[]>([])
  const [status, setStatus] = useState("working")
  const [classification, setClassification] = useState("")
  const [incomplete, setIncomplete] = useState(true)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const payload = useMemo(
    () => ({
      matterId,
      oddAnnexureStart,
      asFinal,
      items: selections.map((row) => ({
        kind: row.kind,
        id: row.id,
        ...(row.pageCount.trim() !== "" ? { pageCount: Number(row.pageCount) } : {}),
        confirmed: row.confirmed,
      })),
    }),
    [matterId, oddAnnexureStart, asFinal, selections]
  )

  async function loadCandidates() {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d3/matter-index/buildMatterIndex", { matterId })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const body = next.body as { candidates?: Candidate[] }
      const candidates = Array.isArray(body.candidates) ? body.candidates : []
      setSelections((prev) => {
        if (prev.length > 0) return prev
        return candidates.map((row) => ({ ...row, pageCount: "", confirmed: false }))
      })
    }
    setBusy(false)
  }

  useEffect(() => {
    if (!signedIn || !matterId) return
    void loadCandidates()
    // Load once the lawyer session is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, matterId])

  function move(index: number, delta: number) {
    setSelections((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      const swap = next[index]!
      next[index] = next[target]!
      next[target] = swap
      return next
    })
  }

  async function run(path: string, extra: Record<string, unknown> = {}) {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, path, { ...payload, ...extra })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const body = next.body as {
        rows?: IndexRow[]
        status?: string
        classification?: string
        incomplete?: boolean
        filename?: string
        mediaType?: string
        bytesBase64?: string
      }
      if (Array.isArray(body.rows)) setRows(body.rows)
      if (typeof body.status === "string") setStatus(body.status)
      if (typeof body.classification === "string") setClassification(body.classification)
      if (typeof body.incomplete === "boolean") setIncomplete(body.incomplete)
      if (typeof body.filename === "string" && typeof body.mediaType === "string" && typeof body.bytesBase64 === "string") {
        downloadBase64(body.filename, body.mediaType, body.bytesBase64)
      }
    }
    setBusy(false)
  }

  if (!ready) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl" data-testid="matter-index-heading">
        Matter index
      </h1>
      <p className="text-sm text-muted-foreground">
        Paginated virtual index. Download only. Not a filing and not sent to any court. Estimated pages stay marked until
        the lawyer confirms them. An incomplete index cannot be labelled final.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="matter-index-odd"
          checked={oddAnnexureStart}
          onChange={(e) => setOddAnnexureStart(e.target.checked)}
        />
        Start each annexure on an odd page
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" data-testid="matter-index-final" checked={asFinal} onChange={(e) => setAsFinal(e.target.checked)} />
        Label as final (refused while any page count is estimated)
      </label>
      <ol className="flex flex-col gap-3" data-testid="matter-index-selections">
        {selections.map((row, index) => (
          <li key={`${row.kind}-${row.id}`} className="border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {row.kind}: {row.title}
              </span>
              <Link href={row.vaultHref}>Open</Link>
              <Button type="button" variant="outline" onClick={() => move(index, -1)} data-testid={`matter-index-up-${index}`}>
                Up
              </Button>
              <Button type="button" variant="outline" onClick={() => move(index, 1)} data-testid={`matter-index-down-${index}`}>
                Down
              </Button>
            </div>
            <label className="mt-2 flex flex-wrap items-center gap-2">
              Page count
              <Input
                data-testid={`matter-index-pages-${row.id}`}
                value={row.pageCount}
                onChange={(e) =>
                  setSelections((prev) => prev.map((item, i) => (i === index ? { ...item, pageCount: e.target.value } : item)))
                }
              />
              <input
                type="checkbox"
                data-testid={`matter-index-confirm-${row.id}`}
                checked={row.confirmed}
                onChange={(e) =>
                  setSelections((prev) => prev.map((item, i) => (i === index ? { ...item, confirmed: e.target.checked } : item)))
                }
              />
              Confirmed
            </label>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!signedIn || busy} onClick={() => void run("/api/d3/matter-index/buildMatterIndex")} data-testid="matter-index-preview">
          Preview
        </Button>
        <Button type="button" disabled={!signedIn || busy} onClick={() => void run("/api/d3/matter-index/refreshIndex")} data-testid="matter-index-refresh">
          Refresh
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!signedIn || busy}
          onClick={() => void run("/api/d3/matter-index/exportIndex", { format: "pdf" })}
          data-testid="matter-index-export-pdf"
        >
          Download PDF
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!signedIn || busy}
          onClick={() => void run("/api/d3/matter-index/exportIndex", { format: "docx" })}
          data-testid="matter-index-export-docx"
        >
          Download DOCX
        </Button>
      </div>
      <p className="text-sm" data-testid="matter-index-status">
        Status: {status}
        {classification ? ` · Classification: ${classification}` : ""}
        {incomplete ? " · Estimated pages remain" : ""}
      </p>
      <ol className="list-decimal pl-5 text-sm" data-testid="matter-index-preview-rows">
        {rows.map((row) => (
          <li key={`${row.annexure}-${row.id}`}>
            {row.blankBefore > 0 ? `(blank page ${row.startPage - 1}) ` : ""}
            {row.annexure}: {row.title} · pages {row.startPage}-{row.endPage}
            {row.estimated || !row.confirmed ? " [estimated]" : ""} · <Link href={row.vaultHref}>vault</Link>
          </li>
        ))}
      </ol>
      {call ? <ApiOutcome step="matterIndex" status={call.status} body={call.body} identifier={matterId} /> : null}
    </main>
  )
}
