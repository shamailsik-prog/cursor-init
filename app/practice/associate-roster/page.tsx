"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const BASE = "/api/d6/roster"

type Sheet = {
  banner?: string
  truncated?: boolean
  lines?: Array<{ dayKey: string; title: string; matterId: string; initials: string[]; court: string }>
  groups?: Array<{ key: string; label: string; lineIndexes: number[] }>
  unmarked?: Array<{ matterId: string; title: string; initials: string[] }>
  clashes?: Array<{ dayKey: string; initials: string; matterIds: string[] }>
}

function sheetOf(body: unknown): Sheet | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null
  return body as Sheet
}

export default function AssociateRosterPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [matterId, setMatterId] = useState("")
  const [advocateId, setAdvocateId] = useState("")
  const [fromAdvocateId, setFromAdvocateId] = useState("")
  const [role, setRole] = useState("lead")
  const [from, setFrom] = useState("2026-07-07")
  const [to, setTo] = useState("2026-07-07")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(next: Promise<LawyerCall>) {
    setBusy(true)
    const result = await next
    setCall(result)
    if (result.ok) setSheet(sheetOf(result.body))
    setBusy(false)
  }

  async function onMark(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    await run(postFunction(auth, `${BASE}/markAssociate`, { matterId: matterId.trim(), advocateId: advocateId.trim(), role }))
  }

  function download(body: unknown) {
    if (!body || typeof body !== "object") return
    const record = body as { bytesBase64?: unknown; filename?: unknown; mediaType?: unknown }
    if (typeof record.bytesBase64 !== "string" || typeof record.filename !== "string") return
    const bytes = Uint8Array.from(atob(record.bytesBase64), (ch) => ch.charCodeAt(0))
    const blob = new Blob([bytes], { type: typeof record.mediaType === "string" ? record.mediaType : "application/octet-stream" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = record.filename
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 data-testid="associate-roster-heading">Associate roster</h1>
      <p>Internal marking sheet. Download only. Nothing is sent to a court, by SMS, or by WhatsApp.</p>
      {!ready ? <p>Loading session</p> : null}
      <form className="flex flex-col gap-2" onSubmit={onMark}>
        <Input data-testid="roster-matter" value={matterId} onChange={(event) => setMatterId(event.target.value)} placeholder="Matter id" />
        <Input data-testid="roster-advocate" value={advocateId} onChange={(event) => setAdvocateId(event.target.value)} placeholder="Advocate id" />
        <Input data-testid="roster-from-advocate" value={fromAdvocateId} onChange={(event) => setFromAdvocateId(event.target.value)} placeholder="From advocate id" />
        <select data-testid="roster-role" value={role} onChange={(event) => setRole(event.target.value)}>
          <option value="lead">lead</option>
          <option value="assisting">assisting</option>
          <option value="watching">watching</option>
        </select>
        <div className="flex flex-wrap gap-2">
          <Button data-testid="roster-mark" type="submit" disabled={busy || !signedIn}>
            Mark associate
          </Button>
          <Button
            data-testid="roster-unmark"
            type="button"
            disabled={busy || !signedIn}
            onClick={() => run(postFunction(auth, `${BASE}/unmarkAssociate`, { matterId: matterId.trim(), advocateId: advocateId.trim() }))}
          >
            Unmark
          </Button>
          <Button
            data-testid="roster-reassign"
            type="button"
            disabled={busy || !signedIn}
            onClick={() =>
              run(
                postFunction(auth, `${BASE}/reassignAssociate`, {
                  matterId: matterId.trim(),
                  fromAdvocateId: fromAdvocateId.trim(),
                  toAdvocateId: advocateId.trim(),
                  role,
                })
              )
            }
          >
            Reassign
          </Button>
        </div>
      </form>
      <div className="flex flex-wrap gap-2">
        <Input data-testid="roster-from" value={from} onChange={(event) => setFrom(event.target.value)} placeholder="From" />
        <Input data-testid="roster-to" value={to} onChange={(event) => setTo(event.target.value)} placeholder="To" />
        <Button
          data-testid="roster-by-court"
          type="button"
          disabled={busy || !signedIn}
          onClick={() => run(getFunction(auth, `${BASE}/getRosterByCourt`, { from, to }))}
        >
          Sheet by court
        </Button>
        <Button
          data-testid="roster-by-associate"
          type="button"
          disabled={busy || !signedIn}
          onClick={() => run(getFunction(auth, `${BASE}/getRosterByAssociate`, { from, to }))}
        >
          Sheet by associate
        </Button>
        <Button
          data-testid="roster-history"
          type="button"
          disabled={busy || !signedIn}
          onClick={() => run(getFunction(auth, `${BASE}/getRosterHistory`, { matterId: matterId.trim() }))}
        >
          History
        </Button>
        <Button
          data-testid="roster-export"
          type="button"
          disabled={busy || !signedIn}
          onClick={async () => {
            setBusy(true)
            const result = await postFunction(auth, `${BASE}/exportRosterSheet`, { from, to, format: "pdf", groupBy: "court" })
            setCall(result)
            if (result.ok) download(result.body)
            setBusy(false)
          }}
        >
          Download sheet
        </Button>
      </div>
      {call ? <ApiOutcome step="associate-roster" status={call.status} body={call.body} identifier={call.ok ? "roster" : null} /> : null}
      {sheet?.banner ? <p data-testid="roster-banner">{sheet.banner}</p> : null}
      {sheet?.truncated ? <p data-testid="roster-truncated">More results, narrow the view</p> : null}
      {sheet?.groups ? (
        <div data-testid="roster-sheet">
          {sheet.groups.map((group) => (
            <section key={group.key}>
              <h2>{group.label}</h2>
              <ul>
                {group.lineIndexes.map((index) => {
                  const line = sheet.lines?.[index]
                  if (!line) return null
                  return (
                    <li key={`${group.key}-${line.matterId}-${line.dayKey}`}>
                      {line.dayKey} {line.court} {line.title || line.matterId} ({line.initials.join(", ")})
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
      {sheet?.unmarked ? (
        <div data-testid="roster-unmarked">
          <h2>Marked matters with no appearance</h2>
          <ul>
            {sheet.unmarked.map((line) => (
              <li key={line.matterId}>
                {line.title || line.matterId} ({line.initials.join(", ")})
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {sheet?.clashes ? (
        <div data-testid="roster-clashes">
          <h2>Scheduling clashes</h2>
          <ul>
            {sheet.clashes.map((clash) => (
              <li key={`${clash.dayKey}-${clash.initials}`}>
                {clash.dayKey} {clash.initials} {clash.matterIds.join(", ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </main>
  )
}
