"use client"

import { useCallback, useState, type FormEvent } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type SearchItem = {
  corpusId: string
  citation: string | null
  title: string
  court: string | null
  decisionDate: string | null
  treatment: string
  treatmentAlert: boolean
  locator: string
  score: number
  ratioLine: string | null
}

type Reading = {
  reading: string
  proposition: string
  asAtDate: string | null
  mode: "cases" | "law" | "both"
}

type NoteCitation = {
  citationNo: number
  corpusId: string
  citation: string | null
  locator: string
  score: number
  treatment: string
  treatmentAlert: boolean
}

type NoteDetail = {
  noteId: string
  proposition: string
  matterIds: string[]
  citationsInForce: NoteCitation[]
  removed: unknown[]
  proposalsCount: number
  alertsCount: number
  asAtDate: string | null
  updatedAt: string | null
  nextRunNo?: number
}

type NoteRow = {
  noteId: string
  proposition: string
  citationsInForce: unknown[]
  removed: unknown[]
  proposalsCount: number
  alertsCount: number
  updatedAt: string | null
}

type StatuteHit = {
  id?: string
  name?: string
  shortName?: string
  yearEnacted?: number
  sectionNumber?: string
  currentTitle?: string
}

function itemsOf(body: unknown): SearchItem[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as SearchItem[]) : null
}

function noteItemsOf(body: unknown): NoteRow[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as NoteRow[]) : null
}

function noteDetailOf(body: unknown): NoteDetail | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const note = (body as { note?: unknown }).note
  if (note === null || typeof note !== "object" || Array.isArray(note)) return null
  return note as NoteDetail
}

function statuteItemsOf(body: unknown): StatuteHit[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as StatuteHit[]) : null
}

function listMarker(body: unknown): string | null {
  return itemsOf(body) !== null || noteItemsOf(body) !== null || statuteItemsOf(body) !== null ? "list" : null
}

function clarifyMarker(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const record = body as { proposition?: unknown; reading?: unknown }
  return typeof record.proposition === "string" && record.proposition.trim() !== "" ? record.proposition : null
}

function subscriptionIdOf(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const id = (body as { subscriptionId?: unknown }).subscriptionId
  return typeof id === "string" && id.trim() !== "" ? id : null
}

export default function ResearchWorkspacePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [question, setQuestion] = useState("")
  const [mode, setMode] = useState<"cases" | "law" | "both">("both")
  const [reading, setReading] = useState<Reading | null>(null)
  const [clarifyCall, setClarifyCall] = useState<LawyerCall | null>(null)
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [statuteCall, setStatuteCall] = useState<LawyerCall | null>(null)
  const [shelfCall, setShelfCall] = useState<LawyerCall | null>(null)
  const [noteCall, setNoteCall] = useState<LawyerCall | null>(null)
  const [runCall, setRunCall] = useState<LawyerCall | null>(null)
  const [subscribeCall, setSubscribeCall] = useState<LawyerCall | null>(null)
  const [sessionCall, setSessionCall] = useState<LawyerCall | null>(null)
  const [openNoteId, setOpenNoteId] = useState<string | null>(null)
  const [subscribeTopic, setSubscribeTopic] = useState("")
  const [busy, setBusy] = useState(false)

  const loadShelf = useCallback(async () => {
    if (!signedIn) return
    const next = await getFunction(auth, "/api/d5/research/listResearchNotes", { limit: 20 })
    setShelfCall(next)
  }, [auth, signedIn])

  async function onClarify(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    setReading(null)
    setSearchCall(null)
    const next = await postFunction(auth, "/api/d5/research/clarifyProposition", {
      text: question.trim(),
      mode,
    })
    setClarifyCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      setReading(next.body as Reading)
    }
    setBusy(false)
  }

  async function runSearch(proposition: string) {
    if (!signedIn) return
    setBusy(true)
    const caseSearch =
      mode === "law"
        ? null
        : await getFunction(auth, "/api/d5/research/search", { q: proposition, k: 12, mode })
    setSearchCall(caseSearch)
    if (mode === "law" || mode === "both") {
      const statutes = await getFunction(auth, "/api/d5/research/searchStatutes", {
        q: proposition.split(/\s+/).slice(0, 4).join(" "),
        limit: 10,
      })
      setStatuteCall(statutes)
    } else {
      setStatuteCall(null)
    }
    setBusy(false)
  }

  async function acceptReading() {
    if (!reading || !signedIn) return
    setBusy(true)
    const created = await postFunction(auth, "/api/d5/research/createResearchNote", {
      proposition: reading.proposition,
      asAtDate: reading.asAtDate ?? undefined,
    })
    setNoteCall(created)
    if (created.ok && created.body && typeof created.body === "object") {
      const id = (created.body as { noteId?: string }).noteId
      if (id) setOpenNoteId(id)
    }
    await runSearch(reading.proposition)
    await loadShelf()
    setBusy(false)
  }

  async function saveSession() {
    if (!signedIn) return
    const items = itemsOf(searchCall?.body) ?? []
    const next = await postFunction(auth, "/api/d5/research/saveResearchSession", {
      query: reading?.proposition ?? question.trim(),
      mode,
      items: items.map((row) => ({ corpusId: row.corpusId })),
    })
    setSessionCall(next)
  }

  async function loadNoteDetail(noteId: string) {
    if (!signedIn) return
    setOpenNoteId(noteId)
    const next = await getFunction(auth, "/api/d5/research/getResearchNote", { noteId })
    setNoteCall(next)
  }

  async function runOpenNote() {
    if (!signedIn || !openNoteId) return
    setBusy(true)
    const runNo = openNote?.nextRunNo ?? 1
    const next = await postFunction(auth, "/api/d5/research/runResearchNote", { noteId: openNoteId, runNo })
    setRunCall(next)
    if (next.ok) await loadNoteDetail(openNoteId)
    await loadShelf()
    setBusy(false)
  }

  async function onSubscribe(event: FormEvent) {
    event.preventDefault()
    if (!signedIn || subscribeTopic.trim() === "") return
    const next = await postFunction(auth, "/api/d5/research/subscribeTopic", {
      topic: subscribeTopic.trim(),
    })
    setSubscribeCall(next)
  }

  const searchItems = itemsOf(searchCall?.body)
  const statuteItems = statuteItemsOf(statuteCall?.body)
  const shelfItems = noteItemsOf(shelfCall?.body)
  const openNote = noteDetailOf(noteCall?.body)

  return (
    <main className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-2xl">Research</h1>
        <p className="text-sm text-muted-foreground">
          Living Research over the connected corpus only. Treatment and locators come from corpus records; nothing here is generated case law.
        </p>
      </div>

      <form className="flex flex-col gap-3" onSubmit={onClarify}>
        <label className="text-sm font-medium" htmlFor="research-question">
          Question or proposition
        </label>
        <Input
          id="research-question"
          data-testid="research-question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. Whether bail is grantable under section 497 CrPC"
        />
        <div>
          <span className="text-sm">Mode </span>
          <select
            data-testid="research-mode"
            className="ml-2 rounded border px-2 py-1 text-sm"
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="cases">Cases</option>
            <option value="law">Law</option>
            <option value="both">Both</option>
          </select>
        </div>
        <Button type="submit" disabled={!ready || !signedIn || busy || question.trim() === ""} data-testid="research-clarify">
          Clarify reading
        </Button>
      </form>

      {clarifyCall ? (
        <ApiOutcome
          step="clarifyProposition"
          status={clarifyCall.status}
          body={clarifyCall.body}
          identifier={clarifyMarker(clarifyCall.body)}
        />
      ) : null}

      {reading ? (
        <section className="rounded border p-4" data-testid="research-reading">
          <h2 className="font-heading text-lg">I read this as</h2>
          <p className="mt-2 text-sm">{reading.reading}</p>
          {reading.asAtDate ? (
            <p className="mt-1 text-xs text-muted-foreground">Matter law date (for statute pins): {reading.asAtDate}</p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              Case results reflect the corpus as indexed today. Statute list search does not apply as-at section text here — open a section in the Law Library for a dated version, or mark [REQUIRES VERIFICATION].
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void acceptReading()} disabled={busy} data-testid="research-accept">
              Accept and search
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void runSearch(reading.proposition)} disabled={busy}>
              Search only
            </Button>
          </div>
        </section>
      ) : null}

      {searchCall ? (
        <ApiOutcome step="search" status={searchCall.status} body={searchCall.body} identifier={listMarker(searchCall.body)} />
      ) : null}
      {searchItems && searchItems.length > 0 ? (
        <section>
          <h2 className="font-heading text-lg">Case results</h2>
          <ol className="mt-2 list-decimal pl-5 text-sm">
            {searchItems.map((row) => (
              <li key={row.corpusId} className="mb-3" data-testid="research-hit">
                <div className="font-medium">
                  {row.citation ?? row.locator}{" "}
                  {row.treatmentAlert ? (
                    <span className="text-destructive">[{row.treatment}]</span>
                  ) : (
                    <span className="text-muted-foreground">({row.treatment})</span>
                  )}
                </div>
                <div>{row.title}</div>
                <div className="text-muted-foreground">
                  {[row.court, row.decisionDate].filter(Boolean).join(" · ")} · score {row.score.toFixed(3)}
                </div>
                {row.ratioLine ? <p className="mt-1">{row.ratioLine}</p> : null}
                <Link className="text-xs underline" href={`/practice/library/citations?id=${encodeURIComponent(row.corpusId)}`}>
                  Open in citation viewer
                </Link>
              </li>
            ))}
          </ol>
          <Button type="button" size="sm" className="mt-2" onClick={() => void saveSession()} data-testid="research-save-session">
            Save session
          </Button>
        </section>
      ) : null}

      {statuteCall ? (
        <ApiOutcome
          step="searchStatutes"
          status={statuteCall.status}
          body={statuteCall.body}
          identifier={listMarker(statuteCall.body)}
        />
      ) : null}
      {statuteItems && statuteItems.length > 0 ? (
        <section data-testid="research-statute-results">
          <h2 className="font-heading text-lg">Statute catalogue hits</h2>
          <p className="text-xs text-muted-foreground">
            Summaries from the statute index only — not as-at section text. Use Law Library → section for the edition at a date.
          </p>
          <ul className="mt-2 list-none text-sm">
            {statuteItems.map((row, index) => (
              <li key={row.id ?? `statute-${index}`} className="mb-2 border-b pb-2">
                <span className="font-medium">{row.shortName ?? row.name ?? "Statute"}</span>
                {row.yearEnacted ? <span className="ml-2 text-muted-foreground">({row.yearEnacted})</span> : null}
                {row.sectionNumber ? (
                  <div className="text-muted-foreground">
                    §{row.sectionNumber}
                    {row.currentTitle ? ` — ${row.currentTitle}` : ""}
                  </div>
                ) : (
                  <div className="text-muted-foreground">Section text unavailable in this list view</div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sessionCall ? (
        <ApiOutcome
          step="saveResearchSession"
          status={sessionCall.status}
          body={sessionCall.body}
          identifier={
            sessionCall.body && typeof sessionCall.body === "object" && typeof (sessionCall.body as { sessionId?: unknown }).sessionId === "string"
              ? (sessionCall.body as { sessionId: string }).sessionId
              : null
          }
        />
      ) : null}
      {noteCall ? (
        <ApiOutcome
          step="getResearchNote"
          status={noteCall.status}
          body={noteCall.body}
          identifier={openNoteId}
        />
      ) : null}
      {openNote && openNote.citationsInForce.length > 0 ? (
        <section data-testid="research-note-citations">
          <h2 className="font-heading text-lg">Citations in force</h2>
          <ol className="mt-2 list-decimal pl-5 text-sm">
            {openNote.citationsInForce.map((c) => (
              <li key={c.corpusId}>
                [{c.citationNo}] {c.citation ?? c.locator} ({c.treatment})
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {openNoteId ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" onClick={() => void runOpenNote()} disabled={busy} data-testid="research-run-note">
            Run research on note
          </Button>
          {openNote && Array.isArray(openNote.matterIds) && openNote.matterIds.length === 1 ? (
            <a
              className="text-sm text-primary underline"
              href={`/practice/matters/${openNote.matterIds[0]}/arguments?noteId=${encodeURIComponent(openNoteId)}`}
              data-testid="research-open-arguments"
            >
              Open arguments for this note
            </a>
          ) : null}
        </div>
      ) : null}
      {runCall ? <ApiOutcome step="runResearchNote" status={runCall.status} body={runCall.body} identifier={openNoteId} /> : null}

      <form className="flex flex-col gap-2 rounded border p-4" onSubmit={onSubscribe} data-testid="research-subscribe-form">
        <h2 className="font-heading text-lg">Subscribe (stored only)</h2>
        <p className="text-xs text-muted-foreground">Alerts are recorded for later delivery; nothing is sent from this build.</p>
        <Input
          data-testid="research-subscribe-topic"
          value={subscribeTopic}
          onChange={(e) => setSubscribeTopic(e.target.value)}
          placeholder="Topic to watch"
        />
        <Button type="submit" size="sm" disabled={!signedIn || subscribeTopic.trim() === ""} data-testid="research-subscribe">
          Subscribe
        </Button>
        {subscribeCall ? (
          <ApiOutcome
            step="subscribeTopic"
            status={subscribeCall.status}
            body={subscribeCall.body}
            identifier={subscriptionIdOf(subscribeCall.body)}
          />
        ) : null}
      </form>

      <section>
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-heading text-lg">Research shelf</h2>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadShelf()} disabled={!signedIn}>
            Refresh
          </Button>
        </div>
        {shelfCall ? (
          <ApiOutcome
            step="listResearchNotes"
            status={shelfCall.status}
            body={shelfCall.body}
            identifier={
              shelfItems && shelfItems.length > 0
                ? shelfItems[0]!.noteId
                : shelfCall.ok
                  ? "research-shelf"
                  : null
            }
          />
        ) : null}
        {shelfItems && shelfItems.length === 0 ? <p className="text-sm text-muted-foreground">No notes yet.</p> : null}
        <ul className="mt-2 flex flex-col gap-2 text-sm">
          {shelfItems?.map((row) => (
            <li key={row.noteId}>
              <button type="button" className="text-left underline" onClick={() => void loadNoteDetail(row.noteId)}>
                {row.proposition}
              </button>
              <span className="ml-2 text-muted-foreground">
                {row.citationsInForce.length} in force · {row.removed.length} removed
                {row.proposalsCount > 0 ? ` · ${row.proposalsCount} proposals` : ""}
                {row.alertsCount > 0 ? ` · ${row.alertsCount} alerts` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}