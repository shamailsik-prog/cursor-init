"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { getFunction, postFunction, readCode, type LawyerAuth, type LawyerCall } from "@/app/practice/calls"

type OcrRow = {
  documentId: string
  text: string | null
  confidence: number | null
  lowConfidence: boolean | null
  truncated: boolean
  classification: string
  ocrStatus: string
  reason: string | null
  unavailableReason: string | null
  reviewed: boolean
}

type ReviewItem = {
  documentId: string
  classification: string
  ocrStatus: string
  reason: string | null
  confidence: number | null
  lowConfidence: boolean | null
  unavailableReason: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null
}

function asOcr(body: unknown): OcrRow | null {
  const row = asRecord(body)
  if (!row || typeof row.documentId !== "string") return null
  return {
    documentId: row.documentId,
    text: typeof row.text === "string" ? row.text : null,
    confidence: typeof row.confidence === "number" ? row.confidence : null,
    lowConfidence: typeof row.lowConfidence === "boolean" ? row.lowConfidence : null,
    truncated: row.truncated === true,
    classification: typeof row.classification === "string" ? row.classification : "",
    ocrStatus: typeof row.ocrStatus === "string" ? row.ocrStatus : "none",
    reason: typeof row.reason === "string" ? row.reason : null,
    unavailableReason: typeof row.unavailableReason === "string" ? row.unavailableReason : null,
    reviewed: row.reviewed === true,
  }
}

function asItems(body: unknown): ReviewItem[] {
  const record = asRecord(body)
  const items = record?.items
  if (!Array.isArray(items)) return []
  return items.flatMap((item) => {
    const row = asRecord(item)
    if (!row || typeof row.documentId !== "string") return []
    return [
      {
        documentId: row.documentId,
        classification: typeof row.classification === "string" ? row.classification : "",
        ocrStatus: typeof row.ocrStatus === "string" ? row.ocrStatus : "",
        reason: typeof row.reason === "string" ? row.reason : null,
        confidence: typeof row.confidence === "number" ? row.confidence : null,
        lowConfidence: typeof row.lowConfidence === "boolean" ? row.lowConfidence : null,
        unavailableReason: typeof row.unavailableReason === "string" ? row.unavailableReason : null,
      },
    ]
  })
}

function statusLine(row: OcrRow | null): string {
  if (!row) return "none"
  const reason = row.reason ? ` (${row.reason})` : ""
  return `${row.ocrStatus}${reason}`
}

export function OcrPanel({
  auth,
  matterId,
  documentId,
}: {
  auth: LawyerAuth
  matterId: string
  documentId?: string
}) {
  const [status, setStatus] = useState<OcrRow | null>(null)
  const [textOpen, setTextOpen] = useState(false)
  const [items, setItems] = useState<ReviewItem[]>([])
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const loadList = useCallback(async () => {
    const listed = await getFunction(auth, "/api/d3/ocr/listLowConfidenceOcr", { matterId })
    setCall(listed)
    if (listed.ok) setItems(asItems(listed.body))
  }, [auth, matterId])

  const loadDocument = useCallback(async () => {
    if (!documentId) return
    const result = await getFunction(auth, "/api/d3/ocr/getOcrStatus", { documentId })
    setCall(result)
    setStatus(result.ok ? asOcr(result.body) : null)
  }, [auth, documentId])

  useEffect(() => {
    let cancelled = false
    void getFunction(auth, "/api/d3/ocr/listLowConfidenceOcr", { matterId }).then((listed) => {
      if (cancelled) return
      setCall(listed)
      if (listed.ok) setItems(asItems(listed.body))
    })
    return () => {
      cancelled = true
    }
  }, [auth, matterId])

  useEffect(() => {
    if (!documentId) return
    let cancelled = false
    void getFunction(auth, "/api/d3/ocr/getOcrStatus", { documentId }).then((result) => {
      if (cancelled) return
      setCall(result)
      setStatus(result.ok ? asOcr(result.body) : null)
    })
    return () => {
      cancelled = true
    }
  }, [auth, documentId])

  async function viewText() {
    if (!documentId) return
    setBusy(true)
    const result = await getFunction(auth, "/api/d3/ocr/getOcrText", { documentId })
    setCall(result)
    if (result.ok) {
      setStatus(asOcr(result.body))
      setTextOpen(true)
    }
    setBusy(false)
  }

  async function rerun() {
    if (!documentId) return
    setBusy(true)
    const result = await postFunction(auth, "/api/d3/ocr/reprocessOcr", { documentId })
    setCall(result)
    if (result.ok) await loadDocument()
    setBusy(false)
  }

  async function markReviewed(id: string) {
    setBusy(true)
    const result = await postFunction(auth, "/api/d3/ocr/reviewOcr", { documentId: id })
    setCall(result)
    if (result.ok) {
      await loadList()
      if (id === documentId) await loadDocument()
    }
    setBusy(false)
  }

  const shown = status && status.documentId === documentId ? status : null

  return (
    <section className="flex flex-col gap-3" data-testid="ocr-panel">
      <h2 className="text-lg">OCR</h2>
      {documentId ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm" data-testid="ocr-status">
            Status {statusLine(shown)}
            {shown?.unavailableReason ? ` — ${shown.unavailableReason}` : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void viewText()}>
              View OCR text
            </Button>
            <Button type="button" disabled={busy} onClick={() => void rerun()}>
              Re-run OCR
            </Button>
          </div>
          {textOpen && shown ? (
            <pre className="max-h-64 overflow-auto border p-3 text-sm" data-testid="ocr-text">
              {shown.unavailableReason && !shown.text
                ? shown.unavailableReason
                : (shown.text ?? "No extracted text stored for this version.")}
            </pre>
          ) : null}
        </div>
      ) : (
        <p className="text-sm">Upload or open a document to see its OCR status.</p>
      )}
      <h3 className="text-base">Low-confidence review</h3>
      <ul className="flex flex-col gap-2 text-sm" data-testid="ocr-review-list">
        {items.length === 0 ? <li>No low-confidence OCR results for this matter.</li> : null}
        {items.map((item) => (
          <li key={item.documentId} className="flex flex-col gap-1 border p-2">
            <span>
              {item.documentId} · {item.ocrStatus}
              {item.reason ? ` (${item.reason})` : ""} · {item.classification}
            </span>
            {item.unavailableReason ? <span>{item.unavailableReason}</span> : null}
            <Button type="button" disabled={busy} onClick={() => void markReviewed(item.documentId)}>
              Mark reviewed
            </Button>
          </li>
        ))}
      </ul>
      {call && !call.ok ? <p className="text-sm">OCR request failed ({readCode(call.body)}).</p> : null}
    </section>
  )
}
