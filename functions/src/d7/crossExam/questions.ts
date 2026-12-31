/**
 * Sequenced, witness-specific questions from candidate findings.
 * Each question quotes supporting text, cites source and line, and states
 * the answer sought. Open-ended or risky forms are flagged. No invented facts.
 */

import { createHash } from "node:crypto"
import type { CrossQuestion, Finding, SourceKind } from "./types"

const OPENERS = /\b(why|how|explain|tell us|describe|what happened)\b/i

function citePage(page: number | null, confirmed: boolean): string {
  if (confirmed !== true || page === null) return ""
  return `, page ${page}`
}

function cite(sourceKind: SourceKind, sourceId: string, title: string, line: number, page: number | null, pageConfirmed: boolean): string {
  const kindLabel = sourceKind === "draft" ? "draft" : "document"
  return `${kindLabel} ${title} (${sourceId}) line ${line}${citePage(page, pageConfirmed)}`
}

function flagRisky(question: string): { risky: boolean; openEnded: boolean } {
  const openEnded = OPENERS.test(question)
  return { risky: openEnded, openEnded }
}

function questionId(witnessId: string, findingId: string, sequence: number): string {
  return createHash("sha256").update(`${witnessId}\0${findingId}\0${sequence}`).digest("hex").slice(0, 16)
}

export function questionsFromFindings(input: {
  witnessId: string
  witnessName: string
  findings: readonly Finding[]
}): CrossQuestion[] {
  const grouped = new Map<string, Finding[]>()
  for (const finding of input.findings) {
    const point =
      finding.kind === "omission"
        ? `omission:${finding.factInIssue ?? "issue"}`
        : `${finding.kind}:${finding.factKind}`
    const list = grouped.get(point) ?? []
    list.push(finding)
    grouped.set(point, list)
  }
  const order = [...grouped.keys()].sort((a, b) => a.localeCompare(b))
  const out: CrossQuestion[] = []
  const seenQuestions = new Set<string>()
  let sequence = 1
  for (const pointKey of order) {
    const list = grouped.get(pointKey)!
    for (const finding of list) {
      const record = finding.recordQuote
      const recordSource = finding.recordSource
      if (record === null || recordSource === null) continue
      const quote = record.text
      let question: string
      let answerSought: string
      if (finding.kind === "contradiction" && finding.witnessQuote !== null && finding.witnessSource !== null) {
        question = `You stated, at ${cite(finding.witnessSource.kind, finding.witnessSource.id, finding.witnessSource.title, finding.witnessQuote.line, finding.witnessSource.page, finding.witnessSource.pageConfirmed)}: "${finding.witnessQuote.text}". The record at ${cite(recordSource.kind, recordSource.id, recordSource.title, record.line, recordSource.page, recordSource.pageConfirmed)} states: "${quote}". Do you confirm that these two statements cannot both be true?`
        answerSought = "Concession that the witness statement is inconsistent with the cited record on this point."
      } else if (finding.kind === "admission" && finding.witnessQuote !== null && finding.witnessSource !== null) {
        question = `You stated, at ${cite(finding.witnessSource.kind, finding.witnessSource.id, finding.witnessSource.title, finding.witnessQuote.line, finding.witnessSource.page, finding.witnessSource.pageConfirmed)}: "${finding.witnessQuote.text}". The record at ${cite(recordSource.kind, recordSource.id, recordSource.title, record.line, recordSource.page, recordSource.pageConfirmed)} states: "${quote}". Do you confirm that admission?`
        answerSought = "Confirmation of the admission as it appears in the witness statement and the record."
      } else if (finding.kind === "omission" && typeof finding.factInIssue === "string") {
        question = `Your statement does not mention the fact in issue entered by counsel: "${finding.factInIssue}". The record at ${cite(recordSource.kind, recordSource.id, recordSource.title, record.line, recordSource.page, recordSource.pageConfirmed)} states: "${quote}". Do you accept that this fact is absent from your statement?`
        answerSought = "Concession that the fact in issue is absent from the witness statement."
      } else {
        continue
      }
      if (seenQuestions.has(question)) continue
      seenQuestions.add(question)
      const flags = flagRisky(question)
      out.push({
        questionId: questionId(input.witnessId, finding.findingId, sequence),
        witnessId: input.witnessId,
        witnessName: input.witnessName,
        point: pointKey,
        sequence,
        question,
        answerSought,
        quote,
        sourceKind: recordSource.kind,
        sourceId: recordSource.id,
        sourceTitle: recordSource.title,
        line: record.line,
        page: recordSource.pageConfirmed === true ? recordSource.page : null,
        findingKind: finding.kind,
        findingId: finding.findingId,
        candidateForReview: true,
        risky: flags.risky,
        openEnded: flags.openEnded,
        dismissed: false,
        lawNote: "[REQUIRES VERIFICATION] Any legal characterisation of this point is for counsel.",
      })
      sequence += 1
    }
  }
  return out
}

export function applyOrder(
  questions: readonly CrossQuestion[],
  order: readonly string[],
  dismissed: readonly string[]
): CrossQuestion[] {
  const byId = new Map(questions.map((q) => [q.questionId, q]))
  const dismissedSet = new Set(dismissed)
  const seen = new Set<string>()
  const ordered: CrossQuestion[] = []
  for (const id of order) {
    const q = byId.get(id)
    if (!q || seen.has(id)) continue
    seen.add(id)
    ordered.push({ ...q, dismissed: dismissedSet.has(id) })
  }
  for (const q of questions) {
    if (seen.has(q.questionId)) continue
    ordered.push({ ...q, dismissed: dismissedSet.has(q.questionId) })
  }
  return ordered.map((q, i) => ({ ...q, sequence: i + 1 }))
}

export function renderExportBody(matterId: string, questions: readonly CrossQuestion[]): string {
  const lines = [
    `Cross-examination questions — matter ${matterId}`,
    "Advisory only. Candidate findings for lawyer review. Download only. Not a court filing.",
    "",
  ]
  let currentWitness = ""
  let currentPoint = ""
  for (const q of questions) {
    if (q.dismissed) continue
    if (q.witnessName !== currentWitness) {
      currentWitness = q.witnessName
      currentPoint = ""
      lines.push(`Witness: ${q.witnessName}`)
      lines.push("")
    }
    if (q.point !== currentPoint) {
      currentPoint = q.point
      lines.push(`Point: ${q.point}`)
    }
    const page = q.page === null ? "page not lawyer-confirmed" : `page ${q.page}`
    lines.push(`${q.sequence}. ${q.question}`)
    lines.push(`   Answer sought: ${q.answerSought}`)
    lines.push(`   Quote: "${q.quote}"`)
    lines.push(`   Source: ${q.sourceKind} ${q.sourceTitle} (${q.sourceId}) line ${q.line}, ${page}`)
    if (q.risky || q.openEnded) lines.push("   Flag: risky or open-ended — counsel to decide.")
    lines.push(`   ${q.lawNote ?? ""}`)
    lines.push("")
  }
  return lines.join("\n")
}
