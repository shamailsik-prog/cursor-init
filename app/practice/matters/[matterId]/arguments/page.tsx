"use client"

import { useCallback, useState } from "react"
import { useParams, useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { MatterNav } from "@/app/practice/matter-nav"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type ArgumentPoint = {
  pointId: string
  kind: string
  heading: string
  body: string
  status: string
  requiresVerification: boolean
}

type ArgumentSet = {
  setId: string
  noteId: string
  proposition: string
  points: ArgumentPoint[]
  currentVersion: number
}

function bodyRecord(call: LawyerCall): Record<string, unknown> | null {
  if (!call.ok || !call.body || typeof call.body !== "object") return null
  return call.body as Record<string, unknown>
}

export default function MatterArgumentsPage() {
  const params = useParams()
  const search = useSearchParams()
  const matterId = typeof params.matterId === "string" ? params.matterId : ""
  const noteIdFromQuery = search.get("noteId") ?? ""
  const { auth, ready, signedIn } = useLawyerAuth()
  const [noteId, setNoteId] = useState("")
  const [setId, setSetId] = useState("")
  const [set, setSet] = useState<ArgumentSet | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportText, setExportText] = useState<string | null>(null)

  const activeNoteId = noteIdFromQuery || noteId

  const loadSet = useCallback(
    async (id: string) => {
      if (!auth || !activeNoteId) return
      const out = await getFunction(auth, "/api/d5/arguments/getArgumentSet", { setId: id, noteId: activeNoteId, matterId })
      if (!out.ok) {
        setError(`getArgumentSet failed (${out.status})`)
        return
      }
      const row = bodyRecord(out)
      const loaded = row?.set as ArgumentSet | undefined
      if (!loaded) {
        setError("getArgumentSet missing set")
        return
      }
      setSet(loaded)
    },
    [auth, matterId, activeNoteId]
  )

  async function run(op: "generateArguments" | "generateCounter" | "generateRebuttal") {
    if (!auth || !activeNoteId) return
    setBusy(true)
    setError(null)
    try {
      const path = `/api/d5/arguments/${op}` as const
      const payload: Record<string, string> = { noteId: activeNoteId, matterId }
      if (setId) payload.setId = setId
      const out = await postFunction(auth, path, payload)
      if (!out.ok) {
        setError(`${op} failed (${out.status})`)
        return
      }
      const row = bodyRecord(out)
      const nextId = typeof row?.setId === "string" ? row.setId : ""
      if (!nextId) {
        setError(`${op} missing setId`)
        return
      }
      setSetId(nextId)
      await loadSet(nextId)
    } finally {
      setBusy(false)
    }
  }

  async function pointAction(pointId: string, action: "accept" | "reject") {
    if (!auth || !setId) return
    setBusy(true)
    setError(null)
    try {
      const out = await postFunction(auth, "/api/d5/arguments/updateArgumentPoint", {
        setId,
        pointId,
        action,
      })
      if (!out.ok) {
        setError(`update failed (${out.status})`)
        return
      }
      const row = bodyRecord(out)
      const loaded = row?.set as ArgumentSet | undefined
      if (loaded) setSet(loaded)
    } finally {
      setBusy(false)
    }
  }

  async function exportSet() {
    if (!auth || !setId) return
    const out = await postFunction(auth, "/api/d5/arguments/exportArgumentSet", { setId })
    if (!out.ok) {
      setError(`export failed (${out.status})`)
      return
    }
    const row = bodyRecord(out)
    setExportText(typeof row?.text === "string" ? row.text : null)
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <MatterNav matterId={matterId} />
      <header>
        <h1 className="text-xl font-semibold">Arguments &amp; counter-arguments</h1>
        <p className="text-sm text-muted-foreground">
          Grounded in a Module 18 research note. Every point stays tied to citations already on the note.
        </p>
      </header>
      <label className="flex flex-col gap-1 text-sm">
        Research note id
        <input
          className="rounded border px-2 py-1 font-mono text-sm"
          data-testid="arguments-note-id"
          value={noteIdFromQuery || noteId}
          onChange={(e) => setNoteId(e.target.value.trim())}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={!ready || !signedIn || busy || !activeNoteId}
          data-testid="arguments-generate-main"
          onClick={() => void run("generateArguments")}
        >
          Generate main arguments
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!ready || !signedIn || busy || !activeNoteId}
          data-testid="arguments-generate-counter"
          onClick={() => void run("generateCounter")}
        >
          Add counter-arguments
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!ready || !signedIn || busy || !activeNoteId || !setId}
          data-testid="arguments-generate-rebuttal"
          onClick={() => void run("generateRebuttal")}
        >
          Add rebuttals
        </Button>
        <Button type="button" variant="secondary" disabled={!setId || busy} onClick={() => void exportSet()}>
          Export
        </Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {set ? (
        <section data-testid="arguments-points" className="flex flex-col gap-4">
          <p className="text-sm font-medium">{set.proposition}</p>
          <p className="text-xs text-muted-foreground">
            Set {set.setId} · version {set.currentVersion}
          </p>
          <ul className="list-none space-y-4">
            {set.points.map((p) => (
              <li key={p.pointId} className="rounded border p-3 text-sm" data-testid="argument-point">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {p.heading} <span className="text-muted-foreground">({p.kind})</span>
                  </span>
                  <span className="text-xs uppercase">{p.status}</span>
                </div>
                <p className="whitespace-pre-wrap">{p.body}</p>
                <div className="mt-2 flex gap-2">
                  <Button type="button" size="sm" disabled={busy} onClick={() => void pointAction(p.pointId, "accept")}>
                    Accept
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void pointAction(p.pointId, "reject")}
                  >
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {exportText ? (
        <pre className="max-h-64 overflow-auto rounded border bg-muted p-3 text-xs" data-testid="arguments-export">
          {exportText}
        </pre>
      ) : null}
    </main>
  )
}