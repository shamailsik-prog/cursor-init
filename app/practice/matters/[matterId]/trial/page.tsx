"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type SourceRow = {
  kind: "document" | "draft"
  id: string
  title: string
  classification: string
  needsTranscription: boolean
  unread: boolean
}

type Selection = SourceRow & {
  selected: boolean
  confirmedPage: string
  transcription: string
}

type BriefView = {
  status?: string
  classification?: string
  chronology?: Array<{ date?: string; event?: string; sourceRef?: { citation?: string } }>
  undated?: Array<{ event?: string; sourceRef?: { citation?: string } }>
  orders?: Array<{ date?: string | null; effect?: string; sourceRef?: { citation?: string } }>
  unread?: Array<{ title?: string; reason?: string }>
  overview?: {
    caseOverview?: string
    originOfControversy?: string
    chronologicalNarrative?: string
    currentStage?: string
    strongPoints?: Array<{ point?: string; sourceRef?: { citation?: string } }>
    weakPoints?: Array<{ point?: string; sourceRef?: { citation?: string } }>
    assessmentAndNextSteps?: string
  }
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

export default function TrialBriefPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [rows, setRows] = useState<Selection[]>([])
  const [brief, setBrief] = useState<BriefView | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d7/trial/listTrialSources", { matterId }).then((next) => {
      if (cancelled) return
      setCall(next)
      if (next.ok && next.body && typeof next.body === "object") {
        const items = (next.body as { items?: SourceRow[] }).items
        if (Array.isArray(items)) {
          setRows(
            items.map((row) => ({
              ...row,
              selected: false,
              confirmedPage: "",
              transcription: "",
            }))
          )
        }
      }
    })
    void getFunction(auth, "/api/d7/trial/getTrialBrief", { matterId }).then((next) => {
      if (cancelled) return
      if (next.ok && next.body && typeof next.body === "object") setBrief(next.body as BriefView)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth])

  function selectedItems() {
    return rows
      .filter((row) => row.selected)
      .map((row) => ({
        kind: row.kind,
        id: row.id,
        ...(row.confirmedPage.trim() !== "" ? { confirmedPage: Number(row.confirmedPage) } : {}),
        ...(row.transcription.trim() !== "" ? { transcription: row.transcription } : {}),
      }))
  }

  async function ingest() {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d7/trial/ingestTrialFile", { matterId, items: selectedItems() })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") setBrief(next.body as BriefView)
    setBusy(false)
  }

  async function refresh() {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d7/trial/refreshTrialBrief", { matterId })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") setBrief(next.body as BriefView)
    setBusy(false)
  }

  async function download(format: "pdf" | "docx") {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d7/trial/exportTrialBrief", { matterId, format })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const body = next.body as { filename?: string; mediaType?: string; bytesBase64?: string }
      if (body.filename && body.mediaType && body.bytesBase64) downloadBase64(body.filename, body.mediaType, body.bytesBase64)
    }
    setBusy(false)
  }

  if (!ready) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl" data-testid="trial-heading">
        Trial brief
      </h1>
      <p className="text-sm text-muted-foreground">
        Select existing documents and drafts of this matter. The brief cites every fact to a source. A page is cited only
        when you confirm it; otherwise the line is cited and the page is unknown. Unreadable or image-only files are listed
        as unread. Analytical sections that need lawyer input are labelled. Download only. Not sent to any court.
      </p>
      <ol className="flex flex-col gap-3" data-testid="trial-sources">
        {rows.map((row) => (
          <li key={`${row.kind}-${row.id}`} className="border p-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                data-testid={`trial-select-${row.id}`}
                checked={row.selected}
                onChange={(e) =>
                  setRows((prev) => prev.map((item) => (item.id === row.id && item.kind === row.kind ? { ...item, selected: e.target.checked } : item)))
                }
              />
              {row.title} ({row.kind}, {row.classification})
              {row.unread ? " — unread until transcribed" : ""}
            </label>
            <label className="mt-2 flex flex-col gap-1">
              Confirmed page
              <Input
                data-testid={`trial-page-${row.id}`}
                value={row.confirmedPage}
                onChange={(e) =>
                  setRows((prev) =>
                    prev.map((item) => (item.id === row.id && item.kind === row.kind ? { ...item, confirmedPage: e.target.value } : item))
                  )
                }
              />
            </label>
            <label className="mt-2 flex flex-col gap-1">
              Lawyer transcription
              <textarea
                className="min-h-20 rounded-md border px-2 py-1"
                data-testid={`trial-transcription-${row.id}`}
                value={row.transcription}
                onChange={(e) =>
                  setRows((prev) =>
                    prev.map((item) => (item.id === row.id && item.kind === row.kind ? { ...item, transcription: e.target.value } : item))
                  )
                }
              />
            </label>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button data-testid="trial-ingest" disabled={busy} onClick={() => void ingest()}>
          Build brief
        </Button>
        <Button data-testid="trial-refresh" disabled={busy} onClick={() => void refresh()}>
          Refresh
        </Button>
        <Button data-testid="trial-export-pdf" disabled={busy} onClick={() => void download("pdf")}>
          Download PDF
        </Button>
        <Button data-testid="trial-export-docx" disabled={busy} onClick={() => void download("docx")}>
          Download DOCX
        </Button>
      </div>
      {brief ? (
        <section className="flex flex-col gap-2 text-sm" data-testid="trial-brief">
          <p data-testid="trial-status">
            Status: {brief.status} · Classification: {brief.classification}
          </p>
          <h2 className="font-medium">1. Case overview</h2>
          <p data-testid="trial-overview">{brief.overview?.caseOverview}</p>
          <h2 className="font-medium">2. Origin of the controversy</h2>
          <p>{brief.overview?.originOfControversy}</p>
          <h2 className="font-medium">3. Chronological narrative</h2>
          <p data-testid="trial-narrative">{brief.overview?.chronologicalNarrative}</p>
          <h2 className="font-medium">Chronology</h2>
          <ul data-testid="trial-chronology">
            {(brief.chronology ?? []).map((row, index) => (
              <li key={`c-${index}`}>
                {row.date} {row.event} [{row.sourceRef?.citation}]
              </li>
            ))}
          </ul>
          <h2 className="font-medium">Undated</h2>
          <ul data-testid="trial-undated">
            {(brief.undated ?? []).map((row, index) => (
              <li key={`u-${index}`}>
                {row.event} [{row.sourceRef?.citation}]
              </li>
            ))}
          </ul>
          <h2 className="font-medium">Orders</h2>
          <ul data-testid="trial-orders">
            {(brief.orders ?? []).map((row, index) => (
              <li key={`o-${index}`}>
                {row.date ?? "undated"} {row.effect} [{row.sourceRef?.citation}]
              </li>
            ))}
          </ul>
          <h2 className="font-medium">Unread</h2>
          <ul data-testid="trial-unread">
            {(brief.unread ?? []).map((row, index) => (
              <li key={`r-${index}`}>
                {row.title}: {row.reason}
              </li>
            ))}
          </ul>
          <h2 className="font-medium">4. Current stage</h2>
          <p>{brief.overview?.currentStage}</p>
          <h2 className="font-medium">5. Strong points</h2>
          <ul>
            {(brief.overview?.strongPoints ?? []).map((row, index) => (
              <li key={`s-${index}`}>
                {row.point} [{row.sourceRef?.citation}]
              </li>
            ))}
          </ul>
          <h2 className="font-medium">6. Weak points</h2>
          <ul>
            {(brief.overview?.weakPoints ?? []).map((row, index) => (
              <li key={`w-${index}`}>
                {row.point} [{row.sourceRef?.citation}]
              </li>
            ))}
          </ul>
          <h2 className="font-medium">7. Assessment and next steps</h2>
          <p data-testid="trial-assessment">{brief.overview?.assessmentAndNextSteps}</p>
        </section>
      ) : null}
      {call ? <ApiOutcome step="trial" status={call.status} body={call.body} identifier={matterId} /> : null}
    </main>
  )
}
