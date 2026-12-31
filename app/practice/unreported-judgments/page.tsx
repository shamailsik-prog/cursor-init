"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Meta = {
  parties: string[]
  court: string | null
  decisionDate: string | null
  caseNumber: string | null
  coram: string | null
}

function asMeta(body: unknown): Meta | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (!Array.isArray(rec.parties)) return null
  return {
    parties: rec.parties.filter((p): p is string => typeof p === "string"),
    court: typeof rec.court === "string" ? rec.court : null,
    decisionDate: typeof rec.decisionDate === "string" ? rec.decisionDate : null,
    caseNumber: typeof rec.caseNumber === "string" ? rec.caseNumber : null,
    coram: typeof rec.coram === "string" ? rec.coram : null,
  }
}

async function fileBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary)
}

export default function UnreportedJudgmentsPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [kind, setKind] = useState<"paste" | "docx">("paste")
  const [scope, setScope] = useState<"firm" | "matter">("matter")
  const [classification, setClassification] = useState("internal")
  const [matterId, setMatterId] = useState("")
  const [title, setTitle] = useState("")
  const [text, setText] = useState("")
  const [docxBase64, setDocxBase64] = useState("")
  const [docxName, setDocxName] = useState("")
  const [parties, setParties] = useState("")
  const [court, setCourt] = useState("")
  const [decisionDate, setDecisionDate] = useState("")
  const [caseNumber, setCaseNumber] = useState("")
  const [coram, setCoram] = useState("")
  const [filter, setFilter] = useState<"unreported" | "reported" | "both">("unreported")
  const [query, setQuery] = useState("")
  const [extractCall, setExtractCall] = useState<LawyerCall | null>(null)
  const [uploadCall, setUploadCall] = useState<LawyerCall | null>(null)
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [getCall, setGetCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [lastId, setLastId] = useState<string | null>(null)
  const [hits, setHits] = useState<Array<{ judgmentId: string; source: string; title: string; excerpt: string }>>([])
  const [reportedUnavailable, setReportedUnavailable] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function downloadBase64(filename: string, mediaType: string, bytesBase64: string) {
    const binary = atob(bytesBase64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const blob = new Blob([bytes], { type: mediaType })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    link.click()
    URL.revokeObjectURL(url)
  }

  function applyMeta(meta: Meta) {
    setParties(meta.parties.join(" ; "))
    setCourt(meta.court ?? "")
    setDecisionDate(meta.decisionDate ?? "")
    setCaseNumber(meta.caseNumber ?? "")
    setCoram(meta.coram ?? "")
  }

  async function onExtract(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const body: Record<string, unknown> = { kind, scope }
    if (kind === "paste") body.text = text
    if (kind === "docx") body.docxBase64 = docxBase64
    if (scope === "matter" && matterId.trim()) body.matterId = matterId.trim()
    if (scope === "firm") body.matterId = null
    const next = await postFunction(auth, "/api/d5/unreported/extractJudgmentMeta", body)
    setExtractCall(next)
    const meta = next.ok ? asMeta(next.body) : null
    if (meta) applyMeta(meta)
    setBusy(false)
  }

  async function onUpload(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const body: Record<string, unknown> = {
      kind,
      scope,
      classification,
      title: title.trim(),
      parties: parties.split(";").map((p) => p.trim()).filter(Boolean),
      court: court.trim() || null,
      decisionDate: decisionDate.trim() || null,
      caseNumber: caseNumber.trim() || null,
      coram: coram.trim() || null,
    }
    if (scope === "matter") body.matterId = matterId.trim()
    if (scope === "firm") body.matterId = null
    if (kind === "paste") body.text = text
    if (kind === "docx") body.docxBase64 = docxBase64
    const next = await postFunction(auth, "/api/d5/unreported/uploadUnreported", body)
    setUploadCall(next)
    if (next.ok && next.body && typeof next.body === "object" && !Array.isArray(next.body)) {
      const id = (next.body as { judgmentId?: unknown }).judgmentId
      if (typeof id === "string") setLastId(id)
    }
    setBusy(false)
  }

  async function onSearch(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const params: Record<string, string | undefined> = { q: query.trim(), filter, limit: "20" }
    if (matterId.trim()) params.matterId = matterId.trim()
    const next = await getFunction(auth, "/api/d5/unreported/searchWithSourceFilter", params)
    setSearchCall(next)
    if (next.ok && next.body && typeof next.body === "object" && !Array.isArray(next.body)) {
      const rec = next.body as {
        unreported?: unknown
        reported?: unknown
        reportedUnavailable?: unknown
      }
      const unreported = Array.isArray(rec.unreported) ? rec.unreported : []
      const reported = Array.isArray(rec.reported) ? rec.reported : []
      setHits(
        [...unreported, ...reported].flatMap((row) => {
          if (row === null || typeof row !== "object") return []
          const item = row as Record<string, unknown>
          const id = typeof item.judgmentId === "string" ? item.judgmentId : typeof item.id === "string" ? item.id : ""
          if (!id) return []
          return [
            {
              judgmentId: id,
              source: typeof item.source === "string" ? item.source : "",
              title: typeof item.title === "string" ? item.title : typeof item.caseTitle === "string" ? item.caseTitle : "",
              excerpt: typeof item.excerpt === "string" ? item.excerpt : "",
            },
          ]
        })
      )
      setReportedUnavailable(typeof rec.reportedUnavailable === "string" ? rec.reportedUnavailable : null)
    }
    setBusy(false)
  }

  async function onGet() {
    if (!signedIn || !lastId) return
    setBusy(true)
    setGetCall(await getFunction(auth, "/api/d5/unreported/getUnreported", { judgmentId: lastId }))
    setBusy(false)
  }

  async function onExport() {
    if (!signedIn || !lastId) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/unreported/exportUnreportedCitation", { judgmentId: lastId, format: "pdf" })
    setExportCall(next)
    if (next.ok && next.body && typeof next.body === "object" && !Array.isArray(next.body)) {
      const rec = next.body as { filename?: unknown; mediaType?: unknown; bytesBase64?: unknown }
      if (typeof rec.filename === "string" && typeof rec.mediaType === "string" && typeof rec.bytesBase64 === "string") {
        downloadBase64(rec.filename, rec.mediaType, rec.bytesBase64)
      }
    }
    setBusy(false)
  }

  return (
    <div className="flex flex-col gap-6">
      <h1 data-testid="unreported-heading">Unreported</h1>
      <p className="text-sm text-muted-foreground">
        Manual library of unreported judgments. Paste text or upload DOCX. No URL fetch, no scrape.
        Every citation is marked [REQUIRES VERIFICATION]. Missing metadata stays blank.
      </p>
      {!ready ? <p>Loading session</p> : null}

      <form className="flex flex-col gap-3" onSubmit={onExtract} data-testid="unreported-extract-form">
        <label>
          Kind
          <select data-testid="unreported-kind" value={kind} onChange={(e) => setKind(e.target.value as "paste" | "docx")}>
            <option value="paste">paste</option>
            <option value="docx">docx</option>
          </select>
        </label>
        <label>
          Scope
          <select data-testid="unreported-scope" value={scope} onChange={(e) => setScope(e.target.value as "firm" | "matter")}>
            <option value="matter">matter</option>
            <option value="firm">firm (partner)</option>
          </select>
        </label>
        <Input data-testid="unreported-title" placeholder="title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Input data-testid="unreported-matter" placeholder="matter id" value={matterId} onChange={(e) => setMatterId(e.target.value)} />
        <Input
          data-testid="unreported-classification"
          placeholder="classification"
          value={classification}
          onChange={(e) => setClassification(e.target.value)}
        />
        {kind === "paste" ? (
          <textarea data-testid="unreported-text" placeholder="judgment text" value={text} onChange={(e) => setText(e.target.value)} rows={8} />
        ) : (
          <input
            data-testid="unreported-docx"
            type="file"
            accept=".docx"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file) return
              setDocxName(file.name)
              setDocxBase64(await fileBase64(file))
            }}
          />
        )}
        {docxName ? <p data-testid="unreported-docx-name">{docxName}</p> : null}
        <Button type="submit" data-testid="unreported-extract" disabled={!signedIn || busy}>
          Extract metadata
        </Button>
      </form>
      {extractCall ? (
        <ApiOutcome step="extractJudgmentMeta" status={extractCall.status} body={extractCall.body} identifier={lastId} />
      ) : null}

      <form className="flex flex-col gap-3" onSubmit={onUpload} data-testid="unreported-confirm-form">
        <h2>Confirm metadata</h2>
        <Input data-testid="unreported-parties" placeholder="parties (semicolon separated)" value={parties} onChange={(e) => setParties(e.target.value)} />
        <Input data-testid="unreported-court" placeholder="court" value={court} onChange={(e) => setCourt(e.target.value)} />
        <Input data-testid="unreported-date" placeholder="decision date" value={decisionDate} onChange={(e) => setDecisionDate(e.target.value)} />
        <Input data-testid="unreported-case-number" placeholder="case number" value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} />
        <Input data-testid="unreported-coram" placeholder="coram" value={coram} onChange={(e) => setCoram(e.target.value)} />
        <Button type="submit" data-testid="unreported-upload" disabled={!signedIn || busy}>
          Upload unreported
        </Button>
      </form>
      {uploadCall ? (
        <ApiOutcome step="uploadUnreported" status={uploadCall.status} body={uploadCall.body} identifier={lastId} />
      ) : null}

      <form className="flex flex-col gap-3" onSubmit={onSearch} data-testid="unreported-search-form">
        <h2>Search</h2>
        <select data-testid="unreported-filter" value={filter} onChange={(e) => setFilter(e.target.value as "unreported" | "reported" | "both")}>
          <option value="unreported">unreported</option>
          <option value="reported">reported</option>
          <option value="both">both</option>
        </select>
        <Input data-testid="unreported-query" placeholder="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Button type="submit" data-testid="unreported-search" disabled={!signedIn || busy}>
          Search
        </Button>
      </form>
      {searchCall ? (
        <ApiOutcome step="searchWithSourceFilter" status={searchCall.status} body={searchCall.body} identifier={lastId} />
      ) : null}
      {reportedUnavailable ? (
        <p data-testid="unreported-reported-unavailable">Reported corpus unavailable: {reportedUnavailable}</p>
      ) : null}
      {hits.length > 0 ? (
        <ol className="list-decimal pl-5 text-sm" data-testid="unreported-hits">
          {hits.map((hit) => (
            <li key={`${hit.source}-${hit.judgmentId}`}>
              <span data-testid="unreported-hit-source">{hit.source}</span>
              {" — "}
              {hit.title} — {hit.excerpt}
            </li>
          ))}
        </ol>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" data-testid="unreported-get" disabled={!signedIn || busy || !lastId} onClick={() => void onGet()}>
          Open last
        </Button>
        <Button type="button" data-testid="unreported-export" disabled={!signedIn || busy || !lastId} onClick={() => void onExport()}>
          Download citation
        </Button>
      </div>
      {getCall ? <ApiOutcome step="getUnreported" status={getCall.status} body={getCall.body} identifier={lastId} /> : null}
      {exportCall ? (
        <ApiOutcome step="exportUnreportedCitation" status={exportCall.status} body={exportCall.body} identifier={lastId} />
      ) : null}
    </div>
  )
}
