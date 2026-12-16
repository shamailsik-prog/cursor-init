"use client"

import { useCallback, useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"
import { CITATION_REPORTERS, type CitationDetail, type CitationHit, type CitationReporter } from "@/platform/library/citationView"

type PinItem = {
  id?: string
  citation?: string
  caseTitle?: string | null
  classification?: string
  matterId?: string | null
}

function asRecord(body: unknown): Record<string, unknown> | null {
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function itemsOf(body: unknown): unknown[] | null {
  const record = asRecord(body)
  return record && Array.isArray(record.items) ? record.items : null
}

export default function CitationViewerPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [q, setQ] = useState("")
  const [reporter, setReporter] = useState<CitationReporter | "">("")
  const [matterId, setMatterId] = useState("")
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [detailCall, setDetailCall] = useState<LawyerCall | null>(null)
  const [landmarkCall, setLandmarkCall] = useState<LawyerCall | null>(null)
  const [pinCall, setPinCall] = useState<LawyerCall | null>(null)
  const [pinsCall, setPinsCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const loadPins = useCallback(async () => {
    if (!signedIn) return
    const next = await getFunction(auth, "/api/d5/library/listCitationPins", {})
    setPinsCall(next)
  }, [auth, signedIn])

  useEffect(() => {
    void loadPins()
  }, [loadPins])

  async function runSearch(cursor: string | null) {
    setBusy(true)
    if (cursor === null) {
      setSearchCall(null)
      setDetailCall(null)
    }
    const next = await getFunction(auth, "/api/d5/library/searchCitations", {
      q: q.trim(),
      reporter: reporter || undefined,
      limit: 20,
      cursor: cursor ?? undefined,
    })
    setSearchCall(next)
    setBusy(false)
  }

  function onSearch(event: FormEvent) {
    event.preventDefault()
    void runSearch(null)
  }

  async function openHit(hit: CitationHit) {
    setBusy(true)
    setDetailCall(null)
    const next = await getFunction(auth, "/api/d5/library/getCitation", { id: hit.id })
    setDetailCall(next)
    setBusy(false)
  }

  async function openCitation(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setDetailCall(null)
    const next = await getFunction(auth, "/api/d5/library/getCitation", { citation: q.trim() })
    setDetailCall(next)
    setBusy(false)
  }

  async function runLandmarks(cursor: string | null) {
    setBusy(true)
    if (cursor === null) setLandmarkCall(null)
    const next = await getFunction(auth, "/api/d5/library/getLandmarks", {
      q: q.trim() || undefined,
      reporter: reporter || undefined,
      limit: 20,
      cursor: cursor ?? undefined,
    })
    setLandmarkCall(next)
    setBusy(false)
  }

  async function onPin() {
    const detail = detailOf(detailCall)
    if (!detail) return
    setBusy(true)
    setPinCall(null)
    const next = await postFunction(auth, "/api/d5/library/pinCitation", {
      id: detail.id,
      ...(matterId.trim() ? { matterId: matterId.trim() } : {}),
    })
    setPinCall(next)
    setBusy(false)
    if (next.ok) await loadPins()
  }

  const hits = hitsOf(searchCall)
  const searchCursor = cursorOf(searchCall)
  const detail = detailOf(detailCall)
  const landmarks = landmarkPage(landmarkCall)
  const landmarkCursor = cursorOf(landmarkCall)
  const pins = itemsOf(pinsCall?.body ?? null)

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl" data-testid="citation-heading">
        Citation viewer
      </h1>
      <p className="text-sm">
        Search the authority corpus by a PLD, SCMR, CLC or YLR citation. The search does not send a matter id.
        Privileged and restricted rows stay hidden unless your clearance covers them.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? (
        <p className="text-sm" data-testid="citation-sign-in">
          Sign in required.
        </p>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={onSearch} data-testid="citation-search">
        <label className="flex flex-col gap-1 text-sm">
          Citation or search text
          <Input
            data-testid="citation-search-input"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="2099 SCMR 1001"
          />
        </label>
        <div className="flex flex-wrap gap-2" data-testid="citation-reporters">
          <Button type="button" size="sm" variant={reporter === "" ? "default" : "outline"} onClick={() => setReporter("")}>
            Any reporter
          </Button>
          {CITATION_REPORTERS.map((token) => (
            <Button
              key={token}
              type="button"
              size="sm"
              variant={reporter === token ? "default" : "outline"}
              onClick={() => setReporter(token)}
            >
              {token}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!signedIn || busy}>
            Search
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={openCitation}>
            Open citation
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void runLandmarks(null)}>
            Landmarks
          </Button>
        </div>
      </form>
      {searchCall ? (
        <ApiOutcome step="searchCitations" status={searchCall.status} body={searchCall.body} identifier={hits ? "list" : null} />
      ) : null}
      {hits && hits.length === 0 && !searchCursor ? <p className="text-sm">No visible citations matched.</p> : null}
      {hits && hits.length === 0 && searchCursor ? (
        <p className="text-sm">No visible citations on this page. More rows remain.</p>
      ) : null}
      {hits && hits.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button type="button" className="underline" onClick={() => void openHit(hit)}>
                {hit.citation}
              </button>
              {hit.caseTitle ? <span> · {hit.caseTitle}</span> : null}
              <span> · {hit.classification}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {searchCursor ? (
        <Button
          type="button"
          variant="outline"
          data-testid="citation-search-next"
          disabled={!signedIn || busy}
          onClick={() => void runSearch(searchCursor)}
        >
          Next citations
        </Button>
      ) : null}
      {landmarkCall ? (
        <section className="flex flex-col gap-2">
          <ApiOutcome
            step="getLandmarks"
            status={landmarkCall.status}
            body={landmarkCall.body}
            identifier={landmarks ? "list" : null}
          />
          {landmarks?.landmarkFlag === "not_on_research_view" ? (
            <p className="text-sm">Landmark flags are not on the research reader.</p>
          ) : null}
          {landmarks && landmarks.items.length === 0 && landmarks.landmarkFlag !== "not_on_research_view" && !landmarkCursor ? (
            <p className="text-sm">No landmarks matched.</p>
          ) : null}
          {landmarks && landmarks.items.length === 0 && landmarkCursor ? (
            <p className="text-sm">No landmarks on this page. More rows remain.</p>
          ) : null}
          {landmarks && landmarks.items.length > 0 ? (
            <ul className="flex flex-col gap-2 text-sm">
              {landmarks.items.map((hit) => (
                <li key={hit.id}>
                  <button type="button" className="underline" onClick={() => void openHit(hit)}>
                    {hit.citation}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {landmarkCursor ? (
            <Button
              type="button"
              variant="outline"
              data-testid="citation-landmarks-next"
              disabled={!signedIn || busy}
              onClick={() => void runLandmarks(landmarkCursor)}
            >
              Next landmarks
            </Button>
          ) : null}
        </section>
      ) : null}
      {detailCall ? (
        <ApiOutcome
          step="getCitation"
          status={detailCall.status}
          body={detailCall.body}
          identifier={detail ? detail.citation : null}
        />
      ) : null}
      {detail ? <Detail detail={detail} /> : null}
      {detail && signedIn ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void onPin()
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            Pin to a matter (optional)
            <Input value={matterId} onChange={(event) => setMatterId(event.target.value)} placeholder="matter id" />
          </label>
          <Button type="submit" disabled={busy}>
            Pin citation
          </Button>
        </form>
      ) : null}
      {pinCall ? (
        <ApiOutcome
          step="pinCitation"
          status={pinCall.status}
          body={pinCall.body}
          identifier={typeof asRecord(pinCall.body)?.id === "string" ? "pin" : null}
        />
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg">Firm pins</h2>
        {pinsCall && pins === null ? (
          <ApiOutcome step="listCitationPins" status={pinsCall.status} body={pinsCall.body} identifier={null} />
        ) : null}
        {pins && pins.length === 0 ? <p className="text-sm">No firm pins yet.</p> : null}
        {pins && pins.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {pins.map((row) => {
              const pin = row as PinItem
              return (
                <li key={pin.id ?? pin.citation}>
                  {pin.citation}
                  {pin.caseTitle ? ` · ${pin.caseTitle}` : ""} · {pin.classification}
                </li>
              )
            })}
          </ul>
        ) : null}
      </section>
    </main>
  )
}

function cursorOf(call: LawyerCall | null): string | null {
  const cursor = asRecord(call?.body ?? null)?.nextCursor
  return typeof cursor === "string" && cursor.length > 0 ? cursor : null
}

function hitsOf(call: LawyerCall | null): CitationHit[] | null {
  const items = itemsOf(call?.body ?? null)
  if (!items) return null
  return items.filter(isHit)
}

function isHit(value: unknown): value is CitationHit {
  if (value === null || typeof value !== "object") return false
  const row = value as Record<string, unknown>
  return typeof row.id === "string" && typeof row.citation === "string" && typeof row.classification === "string"
}

function detailOf(call: LawyerCall | null): CitationDetail | null {
  const row = asRecord(call?.body ?? null)
  if (!row || typeof row.citation !== "string" || typeof row.id !== "string") return null
  if (!isHit(row)) return null
  return row as CitationDetail
}

function landmarkPage(call: LawyerCall | null): { items: CitationHit[]; landmarkFlag?: string } | null {
  const row = asRecord(call?.body ?? null)
  const items = hitsOf(call)
  if (!row || !items) return null
  return { items, landmarkFlag: typeof row.landmarkFlag === "string" ? row.landmarkFlag : undefined }
}

function Detail({ detail }: { detail: CitationDetail }) {
  return (
    <article className="flex flex-col gap-3 text-sm" data-testid="citation-detail">
      <h2 className="text-lg">{detail.citation}</h2>
      <p>
        {detail.caseTitle || "Untitled"} · {detail.court || "court not on this row"} · {detail.year ?? "year not on this row"} ·{" "}
        {detail.reporter || "reporter not on this row"} · {detail.benchType || "bench not on this row"} · {detail.classification}
      </p>
      <p>
        Treatment {detail.treatment}
        {detail.overruledBy ? ` · overruled by ${detail.overruledBy}` : ""}
        {detail.isLandmark === true ? " · landmark" : ""}
        {detail.isLandmark === null ? " · landmark flag not on this reader" : ""}
      </p>
      {detail.aliases.length > 0 ? <p>Also cited as {detail.aliases.join("; ")}</p> : null}
      <h3 className="font-medium">Headnotes</h3>
      {detail.textAvailable && detail.headnotes ? <p className="whitespace-pre-wrap">{detail.headnotes}</p> : null}
      {detail.textAvailable && !detail.headnotes ? <p>No headnote on this row.</p> : null}
      {!detail.textAvailable ? <p>This reader does not carry headnotes or judgment text.</p> : null}
      <h3 className="font-medium">Judgment text</h3>
      {detail.textAvailable && detail.fullText ? <p className="whitespace-pre-wrap">{detail.fullText}</p> : null}
      {detail.textAvailable && !detail.fullText ? <p>No full text on this row.</p> : null}
      <h3 className="font-medium">Cited authorities</h3>
      {detail.casesCited.length === 0 ? <p>None on this row.</p> : null}
      {detail.casesCited.length > 0 ? (
        <ul>
          {detail.casesCited.map((citation) => (
            <li key={citation}>{citation}</li>
          ))}
        </ul>
      ) : null}
      <h3 className="font-medium">Citing authorities</h3>
      {!detail.citingAvailable ? <p>Citing authorities are not on this reader.</p> : null}
      {detail.citingAvailable && detail.citing.length === 0 ? <p>No published citing authority on this row.</p> : null}
      {detail.citing.length > 0 ? (
        <ul>
          {detail.citing.map((hit) => (
            <li key={hit.id}>{hit.citation}</li>
          ))}
        </ul>
      ) : null}
      <h3 className="font-medium">Related statutes</h3>
      {!detail.statutesAvailable ? <p>Related statutes are not on this reader.</p> : null}
      {detail.statutesAvailable && detail.statutes.length === 0 ? <p>None on this row.</p> : null}
      {detail.statutes.length > 0 ? (
        <ul>
          {detail.statutes.map((statute) => (
            <li key={statute.label}>{statute.label}</li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs">Source {detail.source}</p>
    </article>
  )
}
