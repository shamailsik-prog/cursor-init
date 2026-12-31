"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type SetRow = {
  setId: string
  proposition: string
  classification: string
  pointCount: number
}

type RecordRow = {
  kind: "document" | "draft"
  id: string
  title: string
  selected: boolean
}

type Placed = {
  pointId: string
  heading: string
  body: string
  explanation: string
  placement: string
}

type Flank = {
  pointId: string
  heading: string
  kinds: string[]
  explanation: string
  lawyerResponse: string | null
}

type Plan = {
  classification?: string
  opening?: Placed | null
  main?: Placed[]
  alternative?: Placed[]
  reserve?: Placed[]
  flanks?: Flank[]
  lawNote?: string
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

export default function ArgumentStrategyPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [sets, setSets] = useState<SetRow[]>([])
  const [records, setRecords] = useState<RecordRow[]>([])
  const [setId, setSetId] = useState("")
  const [addedHeading, setAddedHeading] = useState("")
  const [addedBody, setAddedBody] = useState("")
  const [order, setOrder] = useState<string[]>([])
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [plan, setPlan] = useState<Plan | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d5/argument-strategy/listStrategyInputs", { matterId }).then((next) => {
      if (cancelled) return
      setCall(next)
      if (next.ok && next.body && typeof next.body === "object") {
        const body = next.body as { sets?: SetRow[]; recordSources?: Array<{ kind: "document" | "draft"; id: string; title: string }> }
        if (Array.isArray(body.sets)) {
          setSets(body.sets)
          if (body.sets[0]) setSetId(body.sets[0].setId)
        }
        if (Array.isArray(body.recordSources)) {
          setRecords(body.recordSources.map((row) => ({ ...row, selected: false })))
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth])

  function payload() {
    const contentions =
      addedHeading.trim() !== "" && addedBody.trim() !== ""
        ? [{ pointId: "lawyer-added-1", heading: addedHeading.trim(), body: addedBody.trim(), kind: "main", status: "accepted" }]
        : undefined
    return {
      matterId,
      setId,
      ...(contentions ? { contentions } : {}),
      ...(order.length > 0 ? { order } : {}),
      ...(Object.keys(responses).length > 0 ? { lawyerResponses: responses } : {}),
      recordSources: records.filter((row) => row.selected).map((row) => ({ kind: row.kind, id: row.id })),
    }
  }

  async function build() {
    if (!signedIn || !setId) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/argument-strategy/buildStrategy", payload())
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const built = next.body as Plan
      setPlan(built)
      const ids = [
        built.opening?.pointId,
        ...(built.main ?? []).map((row) => row.pointId),
        ...(built.alternative ?? []).map((row) => row.pointId),
        ...(built.reserve ?? []).map((row) => row.pointId),
      ].filter((id): id is string => typeof id === "string")
      setOrder(ids)
    }
    setBusy(false)
  }

  function move(pointId: string, dir: -1 | 1) {
    setOrder((prev) => {
      const idx = prev.indexOf(pointId)
      if (idx < 0) return prev
      const next = idx + dir
      if (next < 0 || next >= prev.length) return prev
      const copy = [...prev]
      const swap = copy[idx]!
      copy[idx] = copy[next]!
      copy[next] = swap
      return copy
    })
  }

  async function download(format: "pdf" | "docx") {
    if (!signedIn || !setId) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/argument-strategy/exportStrategy", { ...payload(), format })
    setCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const body = next.body as { filename?: string; mediaType?: string; bytesBase64?: string }
      if (body.filename && body.mediaType && body.bytesBase64) downloadBase64(body.filename, body.mediaType, body.bytesBase64)
    }
    setBusy(false)
  }

  if (!ready) return <p className="text-sm text-muted-foreground">Loading…</p>

  const placed = [
    ...(plan?.opening ? [plan.opening] : []),
    ...(plan?.main ?? []),
    ...(plan?.alternative ?? []),
    ...(plan?.reserve ?? []),
  ]

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl" data-testid="strategy-heading">
        Argument strategy
      </h1>
      <p className="text-sm text-muted-foreground">
        Advisory deployment plan from an existing argument set. Ranking uses listed authorities, lawyer-accepted status,
        record support and unanswered counters. No prediction percentages. Bench intelligence is out of scope. Download
        only. Not sent to any court.
      </p>
      <p data-testid="strategy-verification">[REQUIRES VERIFICATION]</p>
      <label className="text-sm">
        Argument set
        <select
          className="mt-1 w-full border p-2"
          data-testid="strategy-set"
          value={setId}
          onChange={(e) => setSetId(e.target.value)}
        >
          {sets.map((row) => (
            <option key={row.setId} value={row.setId}>
              {row.proposition || row.setId} ({row.pointCount})
            </option>
          ))}
        </select>
      </label>
      <ul className="flex flex-col gap-2" data-testid="strategy-records">
        {records.map((row) => (
          <li key={`${row.kind}-${row.id}`} className="text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={row.selected}
                onChange={(e) =>
                  setRecords((prev) =>
                    prev.map((item) => (item.id === row.id && item.kind === row.kind ? { ...item, selected: e.target.checked } : item))
                  )
                }
              />
              {row.title}
            </label>
          </li>
        ))}
      </ul>
      <Input
        data-testid="strategy-added-heading"
        placeholder="Optional lawyer contention heading"
        value={addedHeading}
        onChange={(e) => setAddedHeading(e.target.value)}
      />
      <Input
        data-testid="strategy-added-body"
        placeholder="Optional lawyer contention body"
        value={addedBody}
        onChange={(e) => setAddedBody(e.target.value)}
      />
      <Button data-testid="strategy-build" disabled={busy || !setId} onClick={() => void build()}>
        Build deployment plan
      </Button>
      {plan ? (
        <section className="flex flex-col gap-3" data-testid="strategy-plan">
          <p className="text-sm">Classification {plan.classification}</p>
          <p className="text-sm">{plan.lawNote}</p>
          {placed.map((row) => (
            <article key={row.pointId} className="border p-3 text-sm">
              <p>
                {row.placement}: {row.heading}
              </p>
              <p>{row.body}</p>
              <p>{row.explanation}</p>
              <div className="mt-2 flex gap-2">
                <Button type="button" variant="outline" onClick={() => move(row.pointId, -1)}>
                  Up
                </Button>
                <Button type="button" variant="outline" onClick={() => move(row.pointId, 1)}>
                  Down
                </Button>
              </div>
            </article>
          ))}
          {(plan.flanks ?? []).map((flank) => (
            <article key={flank.pointId} className="border p-3 text-sm" data-testid={`strategy-flank-${flank.pointId}`}>
              <p>
                Flank: {flank.heading} ({flank.kinds.join(", ")})
              </p>
              <p>{flank.explanation}</p>
              <Input
                placeholder="Lawyer response to this flank"
                value={responses[flank.pointId] ?? ""}
                onChange={(e) => setResponses((prev) => ({ ...prev, [flank.pointId]: e.target.value }))}
              />
            </article>
          ))}
          <div className="flex gap-2">
            <Button data-testid="strategy-rebuild" disabled={busy} onClick={() => void build()}>
              Apply order and responses
            </Button>
            <Button data-testid="strategy-export-pdf" disabled={busy} onClick={() => void download("pdf")}>
              Download PDF
            </Button>
            <Button data-testid="strategy-export-docx" disabled={busy} onClick={() => void download("docx")}>
              Download DOCX
            </Button>
          </div>
        </section>
      ) : null}
      {call ? <ApiOutcome step="argumentStrategy" status={call.status} body={call.body} identifier={matterId} /> : null}
    </main>
  )
}
