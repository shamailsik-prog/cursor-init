"use client"

import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { judgeStep } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type ReviewItem = { reviewId?: string; title?: string; currentVersion?: number }
type FlagRow = { id?: string; kind?: string; severity?: string; excerpt?: string; rationale?: string }
type RedlineRow = { available?: boolean; reason?: string; clauseTypeId?: string; diff?: Array<{ header?: string; lines?: Array<{ kind?: string; text?: string }> }> }
type ClauseRow = { heading?: string; clauseTypeId?: string | null; excerpt?: string }
type DiffLine = { kind?: string; text?: string }
type DiffHunk = { header?: string; lines?: DiffLine[] }
type FlagChange = { kind?: string; change?: string; excerpt?: string }
type ClauseChange = { clauseTypeId?: string | null; change?: string; leftHeading?: string | null; rightHeading?: string | null }
type VaultItem = { documentId?: string; title?: string; filename?: string; mimeType?: string; viewerKind?: string }
type SourceKind = "text" | "upload" | "vault"

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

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

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function mimeOf(file: File): string {
  if (file.type) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith(".docx")) return DOCX_MIME
  if (name.endsWith(".pdf")) return "application/pdf"
  return "text/plain"
}

function parseSourceKind(value: string): SourceKind {
  if (value === "upload" || value === "vault") return value
  return "text"
}

function sideLines(hunks: DiffHunk[], side: "left" | "right"): string {
  return hunks
    .flatMap((hunk) => [
      hunk.header ?? "",
      ...(hunk.lines ?? [])
        .filter((line) => {
          if (line.kind === "eq") return true
          return side === "left" ? line.kind === "del" : line.kind === "add"
        })
        .map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text ?? ""}`),
    ])
    .join("\n")
}

function ContractReviewScreen() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [list, setList] = useState<LawyerCall | null>(null)
  const [vaultList, setVaultList] = useState<LawyerCall | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [compareCall, setCompareCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState("Third-party contract review")
  const [contractTypeId, setContractTypeId] = useState("services_agreement")
  const [text, setText] = useState("")
  const [vaultDocumentId, setVaultDocumentId] = useState("")
  const [sourceKind, setSourceKind] = useState<SourceKind>("text")
  const [leftReviewId, setLeftReviewId] = useState("")
  const [rightReviewId, setRightReviewId] = useState("")

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d4/contract-reviews/listContractReviews", { matterId, limit: 20 }).then((result) => {
      if (!cancelled) setList(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, call])

  useEffect(() => {
    if (!signedIn || !matterId || sourceKind !== "vault") return
    let cancelled = false
    void getFunction(auth, "/api/d3/vault/listMatterDocuments", { matterId }).then((result) => {
      if (!cancelled) setVaultList(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, sourceKind])

  const listIdentifier =
    list?.body && typeof list.body === "object" && Array.isArray((list.body as { items?: unknown }).items) ? "list" : null
  const listJudged = list ? judgeStep({ status: list.status, body: list.body, identifier: listIdentifier }) : null
  const items =
    listIdentifier && list?.body && typeof list.body === "object" ? (list.body as { items: ReviewItem[] }).items : []
  const vaultItems =
    vaultList?.body && typeof vaultList.body === "object" && Array.isArray((vaultList.body as { items?: unknown }).items)
      ? (vaultList.body as { items: VaultItem[] }).items.filter((item) => {
          const kind = item.viewerKind
          return kind === "docx" || kind === "pdf" || kind === "text" || item.mimeType === "text/plain"
        })
      : []
  const created =
    call?.body && typeof call.body === "object"
      ? (call.body as {
          reviewId?: string
          currentVersion?: number
          flags?: FlagRow[]
          redlines?: RedlineRow[]
          clauses?: ClauseRow[]
          memorandumBody?: string
        })
      : null
  const compared =
    compareCall?.ok && compareCall.body && typeof compareCall.body === "object"
      ? (compareCall.body as {
          leftReviewId?: string
          rightReviewId?: string
          sourceDiff?: DiffHunk[]
          flagChanges?: FlagChange[]
          clauseMapChanges?: ClauseChange[]
        })
      : null

  async function onReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    setExportCall(null)
    const payload: Record<string, unknown> = {
      matterId,
      title: title.trim(),
      contractTypeId,
      sourceKind,
    }
    if (sourceKind === "vault") payload.documentId = vaultDocumentId.trim()
    else if (sourceKind === "upload") {
      const input = event.currentTarget.elements.namedItem("contractFile")
      const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined
      if (!file) {
        setBusy(false)
        return
      }
      payload.bytesBase64 = await fileToBase64(file)
      payload.mimeType = mimeOf(file)
      payload.filename = file.name
    } else payload.text = text
    const result = await postFunction(auth, "/api/d4/contract-reviews/reviewContract", payload)
    setCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const id = (result.body as { reviewId?: string }).reviewId
      if (id) {
        setLeftReviewId((current) => current || id)
        setRightReviewId(id)
      }
    }
    setBusy(false)
  }

  async function onExport(format: "docx" | "pdf") {
    if (!created?.reviewId) return
    setBusy(true)
    const result = await getFunction(auth, "/api/d4/contract-reviews/exportRiskReport", { reviewId: created.reviewId, format })
    setExportCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const body = result.body as { filename?: string; mediaType?: string; bytesBase64?: string }
      if (body.filename && body.mediaType && body.bytesBase64) downloadBase64(body.filename, body.mediaType, body.bytesBase64)
    }
    setBusy(false)
  }

  async function onOpenReview(reviewId: string) {
    setBusy(true)
    setCall(null)
    setExportCall(null)
    const result = await getFunction(auth, "/api/d4/contract-reviews/getContractReview", { reviewId })
    setCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const id = (result.body as { reviewId?: string }).reviewId
      if (id) {
        setLeftReviewId((current) => current || id)
        setRightReviewId(id)
      }
    }
    setBusy(false)
  }

  async function onCompare(event: FormEvent) {
    event.preventDefault()
    if (!leftReviewId.trim() || !rightReviewId.trim()) return
    setBusy(true)
    setCompareCall(null)
    const result = await getFunction(auth, "/api/d4/contract-reviews/compareVersions", {
      leftReviewId: leftReviewId.trim(),
      rightReviewId: rightReviewId.trim(),
    })
    setCompareCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Contract Review</h1>
      <p className="text-sm">
        Analyse a third-party instrument against the Module 25 clause catalogue. Suggested redlines come only from
        partner-approved firm templates. Pakistani-law points are marked [REQUIRES VERIFICATION] unless a corpus
        citation is attached.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {list && listJudged?.kind === "failure" ? (
        <ApiOutcome step="listContractReviews" status={list.status} body={list.body} identifier={listIdentifier} />
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {items.map((item) =>
            item.reviewId ? (
              <li key={item.reviewId} className="flex flex-wrap items-center gap-2">
                <span>
                  {item.title || item.reviewId} · v{item.currentVersion}
                </span>
                <Button
                  type="button"
                  disabled={!signedIn || busy}
                  onClick={() => void onOpenReview(item.reviewId!)}
                >
                  Open review
                </Button>
              </li>
            ) : null
          )}
        </ul>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onReview(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Catalogue type
          <Input value={contractTypeId} onChange={(event) => setContractTypeId(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Source
          <select
            className="h-8 border px-2"
            value={sourceKind}
            disabled={!signedIn}
            onChange={(event) => setSourceKind(parseSourceKind(event.target.value))}
          >
            <option value="text">Pasted text</option>
            <option value="upload">Upload DOCX, PDF or text</option>
            <option value="vault">Vault document</option>
          </select>
        </label>
        {sourceKind === "vault" ? (
          <>
            {vaultItems.length > 0 ? (
              <label className="flex flex-col gap-1 text-sm">
                Vault document
                <select
                  className="h-8 border px-2"
                  value={vaultDocumentId}
                  disabled={!signedIn}
                  aria-label="Vault document"
                  onChange={(event) => setVaultDocumentId(event.target.value)}
                >
                  <option value="">Select a vault document</option>
                  {vaultItems.map((item) =>
                    item.documentId ? (
                      <option key={item.documentId} value={item.documentId}>
                        {item.title || item.filename || item.documentId}
                      </option>
                    ) : null
                  )}
                </select>
              </label>
            ) : null}
            <label className="flex flex-col gap-1 text-sm">
              Vault document id
              <Input
                value={vaultDocumentId}
                onChange={(event) => setVaultDocumentId(event.target.value)}
                disabled={!signedIn}
                required
              />
            </label>
          </>
        ) : sourceKind === "upload" ? (
          <label className="flex flex-col gap-1 text-sm">
            Contract file
            <input
              name="contractFile"
              type="file"
              required
              disabled={!signedIn}
              aria-label="Contract file"
              accept=".docx,.pdf,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
            />
          </label>
        ) : (
          <label className="flex flex-col gap-1 text-sm">
            Instrument text
            <textarea
              className="min-h-40 border p-2 font-mono text-sm"
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={!signedIn}
              required
              aria-label="Instrument text"
            />
          </label>
        )}
        <Button type="submit" disabled={!signedIn || busy}>
          Review contract
        </Button>
      </form>
      {call ? <ApiOutcome step="reviewContract" status={call.status} body={call.body} identifier={created?.reviewId ?? null} /> : null}
      {created?.reviewId ? (
        <p className="text-sm">
          Review id <span data-testid="review-id">{created.reviewId}</span>
        </p>
      ) : null}
      {created?.flags && created.flags.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm" data-testid="review-flags">
          {created.flags.map((flag) => (
            <li key={flag.id ?? flag.kind}>
              [{flag.severity}] {flag.kind}: {flag.excerpt}
            </li>
          ))}
        </ul>
      ) : null}
      {created?.redlines && created.redlines.length > 0 ? (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap border p-2 text-sm" data-testid="review-redlines">
          {created.redlines
            .map((row) =>
              row.available
                ? `${row.clauseTypeId}\n${(row.diff ?? [])
                    .flatMap((hunk) => [hunk.header, ...(hunk.lines ?? []).map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)])
                    .join("\n")}`
                : `${row.clauseTypeId}: ${row.reason}`
            )
            .join("\n\n")}
        </pre>
      ) : null}
      {created?.memorandumBody ? (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap border p-2 text-sm">{created.memorandumBody}</pre>
      ) : null}
      {created?.reviewId ? (
        <div className="flex flex-wrap gap-3">
          <Button type="button" disabled={!signedIn || busy} onClick={() => void onExport("docx")}>
            Export memorandum DOCX
          </Button>
          <Button type="button" disabled={!signedIn || busy} onClick={() => void onExport("pdf")}>
            Export memorandum PDF
          </Button>
        </div>
      ) : null}
      {exportCall ? (
        <ApiOutcome
          step="exportRiskReport"
          status={exportCall.status}
          body={exportCall.body}
          identifier={created?.reviewId ?? null}
        />
      ) : null}
      <section className="flex flex-col gap-3 border p-3">
        <h2 className="font-heading text-lg">Compare versions</h2>
        <form className="flex flex-col gap-3" onSubmit={(event) => void onCompare(event)}>
          <label className="flex flex-col gap-1 text-sm">
            Left review
            <select
              className="h-8 border px-2"
              value={leftReviewId}
              disabled={!signedIn}
              aria-label="Left review"
              onChange={(event) => setLeftReviewId(event.target.value)}
            >
              <option value="">Select left review</option>
              {items.map((item) =>
                item.reviewId ? (
                  <option key={`left-${item.reviewId}`} value={item.reviewId}>
                    {item.title || item.reviewId}
                  </option>
                ) : null
              )}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Right review
            <select
              className="h-8 border px-2"
              value={rightReviewId}
              disabled={!signedIn}
              aria-label="Right review"
              onChange={(event) => setRightReviewId(event.target.value)}
            >
              <option value="">Select right review</option>
              {items.map((item) =>
                item.reviewId ? (
                  <option key={`right-${item.reviewId}`} value={item.reviewId}>
                    {item.title || item.reviewId}
                  </option>
                ) : null
              )}
            </select>
          </label>
          <Button type="submit" disabled={!signedIn || busy || !leftReviewId || !rightReviewId}>
            Compare versions
          </Button>
        </form>
        {compareCall ? (
          <ApiOutcome
            step="compareVersions"
            status={compareCall.status}
            body={compareCall.body}
            identifier={compared?.leftReviewId ?? (leftReviewId || null)}
          />
        ) : null}
        {compared ? (
          <div className="flex flex-col gap-3" data-testid="review-compare">
            <div className="grid gap-3 md:grid-cols-2">
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap border p-2 text-sm" data-testid="compare-left">
                {sideLines(compared.sourceDiff ?? [], "left")}
              </pre>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap border p-2 text-sm" data-testid="compare-right">
                {sideLines(compared.sourceDiff ?? [], "right")}
              </pre>
            </div>
            <ul className="flex min-h-6 flex-col gap-1 text-sm" data-testid="compare-flag-changes">
              {(compared.flagChanges ?? []).map((row, index) => (
                <li key={`${row.kind}-${row.change}-${index}`}>
                  {row.change} {row.kind}: {row.excerpt}
                </li>
              ))}
            </ul>
            <ul className="flex min-h-6 flex-col gap-1 text-sm" data-testid="compare-clause-map-changes">
              {(compared.clauseMapChanges ?? []).map((row, index) => (
                <li key={`${row.clauseTypeId}-${row.change}-${index}`}>
                  {row.change} {row.clauseTypeId}: {row.leftHeading ?? "—"} → {row.rightHeading ?? "—"}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </main>
  )
}

export default function ContractReviewPage() {
  const { auth } = useLawyerAuth()
  return <ContractReviewScreen key={auth.uid || "signed-out"} />
}
