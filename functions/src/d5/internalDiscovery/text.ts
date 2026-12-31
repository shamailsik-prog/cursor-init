import type { DocumentData } from "firebase-admin/firestore"
import { keywordsOf } from "../knowledge/chunk"
import { markUnverifiedExcerpt } from "../knowledge/classify"
import { MAX_EXCERPT_CHARS } from "./types"

function joinPoints(row: DocumentData): string {
  const points = Array.isArray(row.points) ? row.points : []
  const chunks: string[] = []
  for (const p of points) {
    if (p === null || typeof p !== "object") continue
    const rec = p as Record<string, unknown>
    if (typeof rec.title === "string") chunks.push(rec.title)
    if (typeof rec.argument === "string") chunks.push(rec.argument)
    if (typeof rec.summary === "string") chunks.push(rec.summary)
  }
  return chunks.join("\n")
}

export function researchNoteText(note: DocumentData): string {
  const parts = [
    typeof note.proposition === "string" ? note.proposition : "",
    typeof note.area === "string" ? note.area : "",
    typeof note.forum === "string" ? note.forum : "",
    typeof note.settledPosition === "string" ? note.settledPosition : "",
  ]
  return parts.filter(Boolean).join("\n")
}

export function argumentSetText(row: DocumentData): string {
  const head = typeof row.proposition === "string" ? row.proposition : ""
  return [head, joinPoints(row)].filter(Boolean).join("\n")
}

export function compendiumText(row: DocumentData): string {
  const note = row.note && typeof row.note === "object" ? (row.note as Record<string, unknown>) : {}
  const parts = [
    typeof note.proposition === "string" ? note.proposition : "",
    typeof note.settledPosition === "string" ? note.settledPosition : "",
    typeof note.leadingAuthority === "string" ? note.leadingAuthority : "",
  ]
  return parts.filter(Boolean).join("\n")
}

export function scoreTerms(text: string, terms: readonly string[]): number {
  if (terms.length === 0) return 0
  const hay = text.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (term.length < 2) continue
    if (hay.includes(term)) score += 1
  }
  return score
}

export function excerptAroundTerms(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase()
  let idx = -1
  for (const term of terms) {
    const at = lower.indexOf(term.toLowerCase())
    if (at >= 0 && (idx < 0 || at < idx)) idx = at
  }
  let slice = text
  if (idx > 80) slice = text.slice(idx - 80)
  if (slice.length > MAX_EXCERPT_CHARS) slice = slice.slice(0, MAX_EXCERPT_CHARS)
  return markUnverifiedExcerpt(slice.trim())
}

export function titleFor(type: string, row: DocumentData, fallbackId: string): string {
  if (type === "research_note") {
    const p = typeof row.proposition === "string" ? row.proposition.trim() : ""
    return p.length > 0 ? markUnverifiedExcerpt(p.slice(0, 120)) : `Research note ${fallbackId}`
  }
  if (type === "argument_set") {
    const p = typeof row.proposition === "string" ? row.proposition.trim() : ""
    return p.length > 0 ? markUnverifiedExcerpt(p.slice(0, 120)) : `Argument set ${fallbackId}`
  }
  if (type === "compendium") {
    const note = row.note && typeof row.note === "object" ? (row.note as Record<string, unknown>) : {}
    const p = typeof note.proposition === "string" ? note.proposition.trim() : ""
    return p.length > 0 ? markUnverifiedExcerpt(p.slice(0, 120)) : `Compendium ${fallbackId}`
  }
  if (type === "draft") {
    const t = typeof row.title === "string" ? row.title.trim() : ""
    return t.length > 0 ? markUnverifiedExcerpt(t.slice(0, 120)) : `Draft ${fallbackId}`
  }
  return fallbackId
}

export function queryTerms(query: string): string[] {
  return keywordsOf(query, 12)
}