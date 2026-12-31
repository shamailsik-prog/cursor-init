"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type SourceKind = "paste" | "docx" | "draft"
type SourceType = "drafting_dna" | "treatise" | "notes" | "precedent" | "draft"

type SourceRow = {
  sourceId: string
  title: string
  kind: string
  sourceType: string
  classification: string
  matterId: string | null
  chunkCount: number
  status: string
}

type Hit = {
  sourceId: string
  chunkId: string
  title: string
  excerpt: string
  score: number
  classification: string
  sourceType: string
  provenance?: string
  verification?: string
}

function asInjected(body: unknown): { sourceId: string; chunkCount: number; status: string; classification: string } | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (typeof rec.sourceId !== "string") return null
  return rec as { sourceId: string; chunkCount: number; status: string; classification: string }
}

function asSources(body: unknown): SourceRow[] {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return []
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as SourceRow[]) : []
}

function asHits(body: unknown): Hit[] {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return []
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as Hit[]) : []
}

function asStatus(body: unknown): SourceRow | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (typeof rec.sourceId !== "string") return null
  return rec as unknown as SourceRow
}

async function fileBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary)
}

export default function KnowledgePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [title, setTitle] = useState("")
  const [kind, setKind] = useState<SourceKind>("paste")
  const [sourceType, setSourceType] = useState<SourceType>("drafting_dna")
  const [classification, setClassification] = useState("internal")
  const [matterId, setMatterId] = useState("")
  const [draftId, setDraftId] = useState("")
  const [moduleName, setModuleName] = useState("")
  const [text, setText] = useState("")
  const [docxName, setDocxName] = useState("")
  const [docxBase64, setDocxBase64] = useState("")
  const [query, setQuery] = useState("")
  const [injectCall, setInjectCall] = useState<LawyerCall | null>(null)
  const [listCall, setListCall] = useState<LawyerCall | null>(null)
  const [statusCall, setStatusCall] = useState<LawyerCall | null>(null)
  const [reindexCall, setReindexCall] = useState<LawyerCall | null>(null)
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [sources, setSources] = useState<SourceRow[]>([])
  const [hits, setHits] = useState<Hit[]>([])
  const [lastId, setLastId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onInject(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const body: Record<string, unknown> = {
      kind,
      sourceType,
      title: title.trim(),
      classification,
      scope: matterId.trim() ? "matter" : "firm",
    }
    if (matterId.trim()) body.matterId = matterId.trim()
    if (moduleName.trim()) body.moduleName = moduleName.trim()
    if (kind === "paste") body.text = text
    if (kind === "docx") body.docxBase64 = docxBase64
    if (kind === "draft") body.draftId = draftId.trim()
    const next = await postFunction(auth, "/api/d5/knowledge/injectSource", body)
    setInjectCall(next)
    const injected = next.ok ? asInjected(next.body) : null
    if (injected) setLastId(injected.sourceId)
    setBusy(false)
  }

  async function onList() {
    if (!signedIn) return
    setBusy(true)
    const query: Record<string, string | undefined> = { limit: "40" }
    if (matterId.trim()) query.matterId = matterId.trim()
    const next = await getFunction(auth, "/api/d5/knowledge/listSources", query)
    setListCall(next)
    if (next.ok) setSources(asSources(next.body))
    setBusy(false)
  }

  async function onStatus(sourceId: string) {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d5/knowledge/getInjectionStatus", { sourceId })
    setStatusCall(next)
    const row = next.ok ? asStatus(next.body) : null
    if (row) setLastId(row.sourceId)
    setBusy(false)
  }

  async function onReindex(sourceId: string) {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/knowledge/reindexKnowledge", { sourceId })
    setReindexCall(next)
    setBusy(false)
  }

  async function onSearch(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const params: Record<string, string | undefined> = { q: query.trim() }
    if (matterId.trim()) params.matterId = matterId.trim()
    const next = await getFunction(auth, "/api/d5/knowledge/searchKnowledge", params)
    setSearchCall(next)
    if (next.ok) setHits(asHits(next.body))
    setBusy(false)
  }

  if (!ready) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl" data-testid="knowledge-heading">
        Knowledge
      </h1>
      <p className="text-sm text-muted-foreground">
        Add firm Drafting DNA, treatises, notes and precedents as pasted text, a DOCX file, or a readable draft. Sources
        are chunked and keyword-indexed. No URL fetch and no embeddings.
      </p>
      <p className="rounded-md border border-amber-400/60 bg-amber-50 px-3 py-2 text-sm" data-testid="knowledge-unverified-banner">
        User-supplied · UNVERIFIED. Hits are not verified law. Citation-like text is marked [REQUIRES VERIFICATION].
      </p>
      {!signedIn ? <p className="text-sm">Sign in to inject knowledge.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={onInject}>
        <label className="text-sm">
          Title
          <Input data-testid="knowledge-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="text-sm">
          Kind
          <select
            className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
            data-testid="knowledge-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as SourceKind)}
          >
            <option value="paste">Pasted text</option>
            <option value="docx">DOCX</option>
            <option value="draft">Readable draft</option>
          </select>
        </label>
        <label className="text-sm">
          Source type
          <select
            className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
            data-testid="knowledge-source-type"
            value={sourceType}
            onChange={(e) => setSourceType(e.target.value as SourceType)}
          >
            <option value="drafting_dna">Drafting DNA</option>
            <option value="treatise">Treatise</option>
            <option value="notes">Notes</option>
            <option value="precedent">Precedent</option>
            <option value="draft">Draft</option>
          </select>
        </label>
        <label className="text-sm">
          Classification
          <select
            className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
            data-testid="knowledge-classification"
            value={classification}
            onChange={(e) => setClassification(e.target.value)}
          >
            <option value="public">public</option>
            <option value="internal">internal</option>
            <option value="confidential">confidential</option>
            <option value="privileged">privileged</option>
            <option value="privileged-restricted">privileged-restricted</option>
          </select>
        </label>
        <label className="text-sm">
          Matter id (optional for firm-wide DNA)
          <Input data-testid="knowledge-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} />
        </label>
        <label className="text-sm">
          DNA module name
          <Input data-testid="knowledge-module" value={moduleName} onChange={(e) => setModuleName(e.target.value)} />
        </label>
        {kind === "paste" ? (
          <label className="text-sm">
            Pasted text
            <textarea
              className="mt-1 min-h-32 w-full rounded-md border bg-background px-3 py-2 text-sm"
              data-testid="knowledge-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        ) : null}
        {kind === "docx" ? (
          <label className="text-sm">
            DOCX file {docxName ? `(${docxName})` : ""}
            <Input
              data-testid="knowledge-docx"
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) {
                  setDocxName("")
                  setDocxBase64("")
                  return
                }
                setDocxName(file.name)
                void fileBase64(file).then(setDocxBase64)
              }}
            />
          </label>
        ) : null}
        {kind === "draft" ? (
          <label className="text-sm">
            Draft id
            <Input data-testid="knowledge-draft" value={draftId} onChange={(e) => setDraftId(e.target.value)} />
          </label>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!signedIn || busy} data-testid="knowledge-inject">
            Add source
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onList()} data-testid="knowledge-list">
            List sources
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!signedIn || busy || !lastId}
            onClick={() => lastId && void onReindex(lastId)}
            data-testid="knowledge-reindex"
          >
            Rebuild index
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!signedIn || busy || !lastId}
            onClick={() => lastId && void onStatus(lastId)}
            data-testid="knowledge-status"
          >
            Injection status
          </Button>
        </div>
      </form>
      <form className="flex flex-col gap-3" onSubmit={onSearch}>
        <label className="text-sm">
          Search
          <Input data-testid="knowledge-query" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <Button type="submit" disabled={!signedIn || busy} data-testid="knowledge-search">
          Search knowledge
        </Button>
      </form>
      {sources.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm" data-testid="knowledge-source-list">
          {sources.map((row) => (
            <li key={row.sourceId}>
              {row.title} · {row.sourceType} · {row.status} · {row.chunkCount} chunks
            </li>
          ))}
        </ul>
      ) : null}
      {hits.length > 0 ? (
        <ol className="list-decimal pl-5 text-sm" data-testid="knowledge-hits">
          {hits.map((hit) => (
            <li key={hit.chunkId}>
              <span data-testid="knowledge-hit-provenance">User-supplied · UNVERIFIED</span>
              {" — "}
              {hit.title} ({hit.score}) — {hit.excerpt}
            </li>
          ))}
        </ol>
      ) : null}
      {injectCall ? (
        <ApiOutcome step="injectSource" status={injectCall.status} body={injectCall.body} identifier={lastId} />
      ) : null}
      {listCall ? <ApiOutcome step="listSources" status={listCall.status} body={listCall.body} identifier={lastId} /> : null}
      {statusCall ? (
        <ApiOutcome step="getInjectionStatus" status={statusCall.status} body={statusCall.body} identifier={lastId} />
      ) : null}
      {reindexCall ? (
        <ApiOutcome step="reindexKnowledge" status={reindexCall.status} body={reindexCall.body} identifier={lastId} />
      ) : null}
      {searchCall ? (
        <ApiOutcome step="searchKnowledge" status={searchCall.status} body={searchCall.body} identifier={lastId} />
      ) : null}
      <p className="text-sm">
        Research lives on the{" "}
        <Link href="/practice/research" data-testid="knowledge-research-link">
          Research
        </Link>{" "}
        shelf.
      </p>
    </main>
  )
}
