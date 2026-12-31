"use client"

import { useMemo, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Candidate = {
  kind: "document" | "draft"
  id: string
  title: string
  classification: string
}

type Question = {
  questionId: string
  witnessId: string
  witnessName: string
  point: string
  sequence: number
  question: string
  answerSought: string
  quote: string
  sourceKind: string
  sourceId: string
  sourceTitle: string
  line: number
  page: number | null
  findingKind: string
  candidateForReview: boolean
  risky: boolean
  openEnded: boolean
  dismissed: boolean
}

type WitnessForm = {
  name: string
  statementIdsRaw: string
  recordIdsRaw: string
}

type GenerateBody = {
  matterId?: string
  classification?: string
  questions?: Question[]
  unread?: Array<{ kind: string; id: string; title: string; reason: string }>
  stored?: boolean
  filed?: boolean
  transmitted?: boolean
  p1Used?: boolean
  candidates?: Candidate[]
}

function asGenerate(body: unknown): GenerateBody | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  return body as GenerateBody
}

function splitIds(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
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

export default function WitnessCrossExamPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [matterId, setMatterId] = useState("")
  const [witnesses, setWitnesses] = useState<WitnessForm[]>([
    { name: "Opposing witness", statementIdsRaw: "", recordIdsRaw: "" },
  ])
  const [factsRaw, setFactsRaw] = useState("")
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [questions, setQuestions] = useState<Question[]>([])
  const [unread, setUnread] = useState<Array<{ kind: string; id: string; title: string; reason: string }>>([])
  const [classification, setClassification] = useState("")
  const [listCall, setListCall] = useState<LawyerCall | null>(null)
  const [generateCall, setGenerateCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const factsInIssue = factsRaw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)

  const payload = useMemo(
    () => ({
      matterId,
      witnesses: witnesses.map((w, i) => ({
        witnessId: `w${i + 1}`,
        name: w.name,
        statementIds: splitIds(w.statementIdsRaw).map((id) => ({ kind: "document" as const, id })),
        recordIds: splitIds(w.recordIdsRaw).map((id) => {
          const draft = candidates.find((c) => c.id === id && c.kind === "draft")
          return { kind: (draft ? "draft" : "document") as "document" | "draft", id }
        }),
      })),
      factsInIssue,
      order: questions.map((q) => q.questionId),
      dismissed: questions.filter((q) => q.dismissed).map((q) => q.questionId),
    }),
    [matterId, witnesses, factsInIssue, questions, candidates]
  )

  const canGenerate =
    signedIn &&
    matterId.trim() !== "" &&
    witnesses.every((w) => splitIds(w.statementIdsRaw).length > 0 && splitIds(w.recordIdsRaw).length > 0)

  async function onList(e: FormEvent) {
    e.preventDefault()
    if (!signedIn || matterId.trim() === "") return
    setBusy(true)
    try {
      const next = await getFunction(auth, "/api/d7/cross-exam/listCrossExamSources", { matterId })
      setListCall(next)
      const body = asGenerate(next.body)
      setCandidates(Array.isArray(body?.candidates) ? body.candidates : [])
      if (typeof body?.classification === "string") setClassification(body.classification)
    } finally {
      setBusy(false)
    }
  }

  async function onGenerate() {
    if (!canGenerate) return
    setBusy(true)
    try {
      const next = await postFunction(auth, "/api/d7/cross-exam/generateCrossQuestions", payload)
      setGenerateCall(next)
      const body = asGenerate(next.body)
      if (Array.isArray(body?.questions)) setQuestions(body.questions)
      if (Array.isArray(body?.unread)) setUnread(body.unread)
      if (typeof body?.classification === "string") setClassification(body.classification)
    } finally {
      setBusy(false)
    }
  }

  async function onReorder() {
    if (!signedIn || questions.length === 0) return
    setBusy(true)
    try {
      const next = await postFunction(auth, "/api/d7/cross-exam/reorderCrossQuestions", payload)
      setGenerateCall(next)
      const body = asGenerate(next.body)
      if (Array.isArray(body?.questions)) setQuestions(body.questions)
    } finally {
      setBusy(false)
    }
  }

  async function onExport(format: "pdf" | "docx") {
    if (!signedIn || questions.length === 0) return
    setBusy(true)
    try {
      const next = await postFunction(auth, "/api/d7/cross-exam/exportCrossQuestions", { ...payload, format })
      setExportCall(next)
      const body = next.body as { filename?: string; mediaType?: string; bytesBase64?: string } | null
      if (typeof body?.filename === "string" && typeof body.mediaType === "string" && typeof body.bytesBase64 === "string") {
        downloadBase64(body.filename, body.mediaType, body.bytesBase64)
      }
    } finally {
      setBusy(false)
    }
  }

  function move(index: number, dir: -1 | 1) {
    const next = index + dir
    if (next < 0 || next >= questions.length) return
    const copy = [...questions]
    const tmp = copy[index]!
    copy[index] = copy[next]!
    copy[next] = tmp
    setQuestions(copy)
  }

  function dismiss(id: string) {
    setQuestions((rows) => rows.map((q) => (q.questionId === id ? { ...q, dismissed: true } : q)))
  }

  function updateWitness(index: number, patch: Partial<WitnessForm>) {
    setWitnesses((rows) => rows.map((w, i) => (i === index ? { ...w, ...patch } : w)))
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl" data-testid="cross-exam-heading">
        Witness cross-exam
      </h1>
      <p className="text-sm text-muted-foreground">
        Advisory only. Candidate contradictions, omissions and admissions from the selected statements and the record.
        Download only — not a court filing. Automatic findings are for lawyer review.{" "}
        <span data-testid="cross-exam-verification">[REQUIRES VERIFICATION] of any legal characterisation.</span>
      </p>
      {ready && !signedIn ? <p className="text-sm">Sign in to prepare cross-examination questions.</p> : null}

      <form className="flex flex-col gap-3" onSubmit={(e) => void onList(e)}>
        <label className="flex flex-col gap-1 text-sm">
          Matter id
          <Input data-testid="cross-exam-matter-id" value={matterId} onChange={(e) => setMatterId(e.target.value)} />
        </label>
        <Button type="submit" disabled={!signedIn || busy || matterId.trim() === ""} data-testid="cross-exam-list">
          Load sources
        </Button>
      </form>

      {candidates.length > 0 ? (
        <ul className="list-disc pl-5 text-sm" data-testid="cross-exam-candidates">
          {candidates.map((c) => (
            <li key={`${c.kind}:${c.id}`}>
              {c.kind} {c.title} ({c.id}) · {c.classification}
            </li>
          ))}
        </ul>
      ) : null}

      {witnesses.map((w, i) => (
        <fieldset key={i} className="flex flex-col gap-3 rounded border p-3" data-testid={`cross-exam-witness-${i}`}>
          <legend className="text-sm font-medium">Opposing witness {i + 1}</legend>
          <label className="flex flex-col gap-1 text-sm">
            Name
            <Input
              data-testid={i === 0 ? "cross-exam-witness-name" : `cross-exam-witness-name-${i}`}
              value={w.name}
              onChange={(e) => updateWitness(i, { name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Witness statement document ids
            <Input
              data-testid={i === 0 ? "cross-exam-statement-ids" : `cross-exam-statement-ids-${i}`}
              value={w.statementIdsRaw}
              onChange={(e) => updateWitness(i, { statementIdsRaw: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Record document or draft ids
            <Input
              data-testid={i === 0 ? "cross-exam-record-ids" : `cross-exam-record-ids-${i}`}
              value={w.recordIdsRaw}
              onChange={(e) => updateWitness(i, { recordIdsRaw: e.target.value })}
            />
          </label>
          {witnesses.length > 1 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setWitnesses((rows) => rows.filter((_, j) => j !== i))}
              data-testid={`cross-exam-remove-witness-${i}`}
            >
              Remove witness
            </Button>
          ) : null}
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={witnesses.length >= 12}
        onClick={() => setWitnesses((rows) => [...rows, { name: "", statementIdsRaw: "", recordIdsRaw: "" }])}
        data-testid="cross-exam-add-witness"
      >
        Add opposing witness
      </Button>

      <label className="flex flex-col gap-1 text-sm">
        Facts in issue (one per line; omissions are flagged only against these)
        <textarea
          className="min-h-24 rounded border px-2 py-1 text-sm"
          data-testid="cross-exam-facts"
          value={factsRaw}
          onChange={(e) => setFactsRaw(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!canGenerate || busy} onClick={() => void onGenerate()} data-testid="cross-exam-generate">
          Generate questions
        </Button>
        <Button type="button" variant="outline" disabled={!signedIn || busy || questions.length === 0} onClick={() => void onReorder()} data-testid="cross-exam-reorder">
          Apply order
        </Button>
        <Button type="button" variant="outline" disabled={!signedIn || busy || questions.length === 0} onClick={() => void onExport("pdf")} data-testid="cross-exam-export-pdf">
          Download PDF
        </Button>
        <Button type="button" variant="outline" disabled={!signedIn || busy || questions.length === 0} onClick={() => void onExport("docx")} data-testid="cross-exam-export-docx">
          Download DOCX
        </Button>
      </div>

      {classification ? <p className="text-sm" data-testid="cross-exam-classification">Classification: {classification}</p> : null}

      {unread.length > 0 ? (
        <ul className="text-sm" data-testid="cross-exam-unread">
          {unread.map((u) => (
            <li key={`${u.kind}:${u.id}`}>
              Unread {u.kind} {u.title} ({u.id}): {u.reason}
            </li>
          ))}
        </ul>
      ) : null}

      {questions.length > 0 ? (
        <ol className="flex flex-col gap-3" data-testid="cross-exam-questions">
          {questions.map((q, i) => (
            <li key={q.questionId} className="rounded border p-3 text-sm" data-testid={`cross-exam-question-${q.questionId}`}>
              <p>
                <strong>{q.sequence}.</strong> {q.witnessName} · {q.point}
              </p>
              <p>
                {q.dismissed ? <em>Dismissed. </em> : null}
                {q.question}
              </p>
              <p>Answer sought: {q.answerSought}</p>
              <p>
                Quote: “{q.quote}” · {q.sourceKind} {q.sourceTitle} line {q.line}
                {q.page === null ? " · page not lawyer-confirmed" : ` · page ${q.page}`}
              </p>
              <p>
                {q.candidateForReview ? "Candidate for lawyer review. " : null}
                {q.risky || q.openEnded ? "Flagged as risky or open-ended. " : null}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={i === 0} onClick={() => move(i, -1)} data-testid={`cross-exam-up-${q.questionId}`}>
                  Up
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={i === questions.length - 1}
                  onClick={() => move(i, 1)}
                  data-testid={`cross-exam-down-${q.questionId}`}
                >
                  Down
                </Button>
                <Button type="button" variant="outline" onClick={() => dismiss(q.questionId)} data-testid={`cross-exam-dismiss-${q.questionId}`}>
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {listCall ? <ApiOutcome step="listCrossExamSources" status={listCall.status} body={listCall.body} identifier={matterId || null} /> : null}
      {generateCall ? (
        <ApiOutcome step="generateCrossQuestions" status={generateCall.status} body={generateCall.body} identifier={matterId || null} />
      ) : null}
      {exportCall ? <ApiOutcome step="exportCrossQuestions" status={exportCall.status} body={exportCall.body} identifier={matterId || null} /> : null}
    </main>
  )
}
