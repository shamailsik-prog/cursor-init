"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Kind = "draft" | "paste" | "docx"

type Inputs = {
  documentTypes: Array<{ id: string; name: string }>
  drafts: Array<{ draftId: string; title: string; documentTypeId: string; classification: string; currentVersion: number }>
  critiques: Array<{ critiqueId: string; kind: string; documentTypeId: string; classification: string; readiness: string }>
}

type Passage = { start: number; end: number; quote: string }

type Critique = {
  critiqueId: string
  classification: string
  sourceText: string
  appliedBody: string
  gaps: Array<{ gapId: string; section: string; reason: string }>
  contentions: Array<{ contentionId: string; mark: string; reason: string; passage: Passage }>
  suggestions: Array<{ suggestionId: string; section: string; text: string; status: string; passage: Passage | null; missingSection: string | null }>
  repetitions: Array<{ repetitionId: string; quote: string; count: number }>
  inconsistencies: Array<{ inconsistencyId: string; kind: string; values: string[] }>
  styleObservations: Array<{ observationId: string; text: string }>
  readiness: { verdict: string; reason: string }
  advisory: string
}

function asInputs(body: unknown): Inputs | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Inputs
  if (!Array.isArray(rec.documentTypes) || !Array.isArray(rec.drafts)) return null
  return rec
}

function asCritique(body: unknown): Critique | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Critique
  if (typeof rec.critiqueId !== "string") return null
  return rec
}

async function fileBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary)
}

function sectionsOf(critique: Critique): string[] {
  const names = new Set<string>()
  for (const gap of critique.gaps) names.add(gap.section)
  for (const row of critique.suggestions) names.add(row.section)
  if (critique.contentions.length > 0) names.add("Contentions")
  if (critique.repetitions.length > 0) names.add("Repetition")
  if (critique.inconsistencies.length > 0) names.add("Consistency")
  return [...names]
}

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

export default function DraftCritiquePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [matterId, setMatterId] = useState("")
  const [kind, setKind] = useState<Kind>("paste")
  const [documentTypeId, setDocumentTypeId] = useState("constitutional_petition_199")
  const [draftId, setDraftId] = useState("")
  const [classification, setClassification] = useState("confidential")
  const [text, setText] = useState("")
  const [docxBase64, setDocxBase64] = useState("")
  const [inputs, setInputs] = useState<Inputs | null>(null)
  const [critique, setCritique] = useState<Critique | null>(null)
  const [listCall, setListCall] = useState<LawyerCall | null>(null)
  const [reviewCall, setReviewCall] = useState<LawyerCall | null>(null)
  const [resolveCall, setResolveCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  async function onLoadInputs(event?: FormEvent) {
    event?.preventDefault()
    if (!signedIn || matterId.trim() === "") return
    setBusy(true)
    const next = await getFunction(auth, "/api/d4/draft-critique/listCritiqueInputs", { matterId: matterId.trim(), limit: "40" })
    setListCall(next)
    if (next.ok) setInputs(asInputs(next.body))
    setBusy(false)
  }

  async function onReview(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const body: Record<string, unknown> = { kind, documentTypeId, matterId: matterId.trim() }
    if (kind === "draft") body.draftId = draftId.trim()
    if (kind === "paste") {
      body.text = text
      body.classification = classification
    }
    if (kind === "docx") {
      body.docxBase64 = docxBase64
      body.classification = classification
    }
    const next = await postFunction(auth, "/api/d4/draft-critique/reviewDraft", body)
    setReviewCall(next)
    if (next.ok) setCritique(asCritique(next.body))
    setBusy(false)
  }

  async function onResolve(suggestionId: string, decision: "accept" | "dismiss") {
    if (!signedIn || !critique) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d4/draft-critique/resolveCritiqueSuggestion", {
      critiqueId: critique.critiqueId,
      suggestionId,
      decision,
    })
    setResolveCall(next)
    if (next.ok) setCritique(asCritique(next.body))
    setBusy(false)
  }

  async function onExport(format: "docx" | "pdf") {
    if (!signedIn || !critique) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d4/draft-critique/exportCritique", { critiqueId: critique.critiqueId, format })
    setExportCall(next)
    if (next.ok && next.body && typeof next.body === "object") {
      const rec = next.body as { filename?: string; mediaType?: string; bytesBase64?: string }
      if (typeof rec.filename === "string" && typeof rec.mediaType === "string" && typeof rec.bytesBase64 === "string") {
        downloadBase64(rec.filename, rec.mediaType, rec.bytesBase64)
      }
    }
    setBusy(false)
  }

  async function onOpen(critiqueId: string) {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d4/draft-critique/getDraftCritique", { critiqueId })
    setReviewCall(next)
    if (next.ok) setCritique(asCritique(next.body))
    setBusy(false)
  }

  if (!ready) return <p>Loading session…</p>

  return (
    <main className="flex flex-col gap-4" data-testid="draft-critique-page">
      <h1 className="text-xl font-semibold" data-testid="draft-critique-heading">
        Draft critique
      </h1>
      <p data-testid="draft-critique-advisory">
        Advisory only. Accepting a suggestion changes a separate downloadable copy. The saved draft, citation gate, and
        approval gate stay as they are. Supported means the draft text supports the contention, not that the legal
        position is correct. Any authority remains [REQUIRES VERIFICATION] unless it is already in the corpus with a
        citation.
      </p>
      <form className="flex flex-col gap-2" onSubmit={onLoadInputs}>
        <label>
          Matter id
          <Input data-testid="draft-critique-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} />
        </label>
        <Button type="submit" data-testid="draft-critique-load" disabled={!signedIn || busy}>
          Load inputs
        </Button>
      </form>
      {listCall ? <ApiOutcome step="listCritiqueInputs" status={listCall.status} body={listCall.body} identifier={matterId || null} /> : null}
      {inputs ? (
        <section data-testid="draft-critique-inputs">
          <h2 className="font-medium">Saved drafts</h2>
          <ul>
            {inputs.drafts.map((row) => (
              <li key={row.draftId}>
                <button type="button" onClick={() => { setKind("draft"); setDraftId(row.draftId); setDocumentTypeId(row.documentTypeId || documentTypeId) }}>
                  {row.title || row.draftId} ({row.classification})
                </button>
              </li>
            ))}
          </ul>
          <h2 className="font-medium">Prior critiques</h2>
          <ul>
            {inputs.critiques.map((row) => (
              <li key={row.critiqueId}>
                <button type="button" data-testid={`draft-critique-open-${row.critiqueId}`} onClick={() => onOpen(row.critiqueId)}>
                  {row.critiqueId} {row.readiness} ({row.classification})
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <form className="flex flex-col gap-2" onSubmit={onReview}>
        <label>
          Input
          <select data-testid="draft-critique-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="draft">Saved draft</option>
            <option value="paste">Paste text</option>
            <option value="docx">Upload DOCX</option>
          </select>
        </label>
        <label>
          Document type
          <select data-testid="draft-critique-type" value={documentTypeId} onChange={(e) => setDocumentTypeId(e.target.value)}>
            {(inputs?.documentTypes ?? [{ id: "constitutional_petition_199", name: "Constitutional Petition (Art. 199)" }]).map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        {kind === "draft" ? (
          <label>
            Draft id
            <Input data-testid="draft-critique-draft-id" value={draftId} onChange={(e) => setDraftId(e.target.value)} />
          </label>
        ) : null}
        {kind !== "draft" ? (
          <label>
            Classification
            <select data-testid="draft-critique-classification" value={classification} onChange={(e) => setClassification(e.target.value)}>
              <option value="internal">internal</option>
              <option value="confidential">confidential</option>
              <option value="privileged">privileged</option>
            </select>
          </label>
        ) : null}
        {kind === "paste" ? (
          <label>
            Draft text
            <textarea
              data-testid="draft-critique-text"
              className="min-h-40 w-full rounded border p-2"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        ) : null}
        {kind === "docx" ? (
          <label>
            DOCX file
            <input
              data-testid="draft-critique-docx"
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                setDocxBase64(await fileBase64(file))
              }}
            />
          </label>
        ) : null}
        <Button type="submit" data-testid="draft-critique-run" disabled={!signedIn || busy}>
          Run critique
        </Button>
      </form>
      {reviewCall ? (
        <ApiOutcome step="reviewDraft" status={reviewCall.status} body={reviewCall.body} identifier={critique?.critiqueId ?? null} />
      ) : null}
      {critique ? (
        <section className="flex flex-col gap-3" data-testid="draft-critique-result">
          <p data-testid="draft-critique-readiness">
            Readiness: {critique.readiness.verdict}. {critique.readiness.reason}
          </p>
          <p>Effective label: {critique.classification}</p>
          <div data-testid="draft-critique-source">
            <h2 className="font-medium">Source text</h2>
            <pre className="whitespace-pre-wrap rounded border p-2 text-sm">{critique.sourceText}</pre>
          </div>
          <div data-testid="draft-critique-sections">
            {sectionsOf(critique).map((section) => (
              <p key={section}>
                <a href={`#section-${section.replaceAll(" ", "-")}`}>{section}</a>
              </p>
            ))}
          </div>
          <div data-testid="draft-critique-gaps">
            <h2 className="font-medium">Gaps</h2>
            {critique.gaps.map((gap) => (
              <article key={gap.gapId} id={`section-${gap.section.replaceAll(" ", "-")}`}>
                <strong>{gap.section}</strong>: {gap.reason}
              </article>
            ))}
          </div>
          <div data-testid="draft-critique-contentions">
            <h2 className="font-medium" id="section-Contentions">
              Contentions
            </h2>
            {critique.contentions.map((row) => (
              <article key={row.contentionId}>
                <a href={`#quote-${row.contentionId}`}>{row.mark}</a>: {row.reason}
                <blockquote id={`quote-${row.contentionId}`}>{row.passage.quote}</blockquote>
              </article>
            ))}
          </div>
          <div data-testid="draft-critique-repetitions">
            <h2 className="font-medium" id="section-Repetition">
              Repeated passages
            </h2>
            {critique.repetitions.map((row) => (
              <p key={row.repetitionId}>
                Repeated {row.count} times: {row.quote}
              </p>
            ))}
          </div>
          <div data-testid="draft-critique-inconsistencies">
            <h2 className="font-medium" id="section-Consistency">
              Inconsistent dates or amounts
            </h2>
            {critique.inconsistencies.map((row) => (
              <p key={row.inconsistencyId}>
                {row.kind}: {row.values.join(" / ")}
              </p>
            ))}
          </div>
          {critique.styleObservations.length > 0 ? (
            <div data-testid="draft-critique-style">
              <h2 className="font-medium">Style observations</h2>
              {critique.styleObservations.map((row) => (
                <p key={row.observationId}>{row.text}</p>
              ))}
            </div>
          ) : null}
          <div data-testid="draft-critique-suggestions">
            <h2 className="font-medium">Suggestions</h2>
            {critique.suggestions.map((row) => (
              <article key={row.suggestionId} className="rounded border p-2">
                <p>
                  {row.section}: {row.text} ({row.status})
                </p>
                {row.passage ? <a href={`#quote-${row.suggestionId}`}>Quoted passage</a> : null}
                {row.missingSection ? <p>Missing section: {row.missingSection}</p> : null}
                {row.passage ? <blockquote id={`quote-${row.suggestionId}`}>{row.passage.quote}</blockquote> : null}
                {row.status === "open" ? (
                  <div className="flex gap-2">
                    <Button type="button" data-testid={`draft-critique-accept-${row.suggestionId}`} onClick={() => onResolve(row.suggestionId, "accept")}>
                      Accept
                    </Button>
                    <Button type="button" data-testid={`draft-critique-dismiss-${row.suggestionId}`} onClick={() => onResolve(row.suggestionId, "dismiss")}>
                      Dismiss
                    </Button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="button" data-testid="draft-critique-export-docx" onClick={() => onExport("docx")}>
              Download DOCX copy
            </Button>
            <Button type="button" data-testid="draft-critique-export-pdf" onClick={() => onExport("pdf")}>
              Download PDF copy
            </Button>
          </div>
          {resolveCall ? (
            <ApiOutcome step="resolveCritiqueSuggestion" status={resolveCall.status} body={resolveCall.body} identifier={critique.critiqueId} />
          ) : null}
          {exportCall ? (
            <ApiOutcome step="exportCritique" status={exportCall.status} body={exportCall.body} identifier={critique.critiqueId} />
          ) : null}
        </section>
      ) : null}
    </main>
  )
}
