/**
 * Deterministic style features from draft body text. Aggregate metrics only — bodies are not stored on profiles.
 */
import { maskOutboundPII } from "@/platform/p1/maskOutboundPII"
import type { StyleFeatureBundle, StyleLengthStats, StyleNumberingPattern, StyleOpenClosePattern } from "./types"

const HEADING_RE =
  /^(?:#{1,6}\s+)?(?:[0-9]+(?:\.[0-9]+)*\.?\s+|[IVXLC]+\.\s+)?([A-Z][A-Z0-9\s'’.,\-/]{2,80})$/
const NUMBERING_RE = /(?:^|\s)((?:\d+(?:\.\d+)*\.?)|\([a-z]\)|\([ivxlc]+\)|[IVXLC]+\.)(?=\s)/gim
const SENTENCE_SPLIT = /(?<=[.!?؟])\s+/

function wordCount(text: string): number {
  const trimmed = text.trim()
  if (trimmed === "") return 0
  return trimmed.split(/\s+/).length
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

function normaliseShape(line: string): string {
  let out = line.trim().replace(/\s+/g, " ")
  out = out.replace(/\d+/g, "#")
  out = out.replace(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g, "[PARTY]")
  out = out.replace(/\b[A-Z]{2,}\b/g, "[TERM]")
  return out.slice(0, 160)
}

function extractHeadingOrder(body: string): string[] {
  const seen = new Set<string>()
  const order: string[] = []
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "") continue
    const m = HEADING_RE.exec(trimmed)
    if (!m) continue
    const label = m[1]!.replace(/\s+/g, " ").trim()
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    order.push(label)
    if (order.length >= 40) break
  }
  return order
}

function extractLengths(body: string): StyleLengthStats {
  const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "")
  const paragraphWords = paragraphs.map(wordCount)
  const sentences = body.split(SENTENCE_SPLIT).map((s) => s.trim()).filter((s) => s !== "")
  const sentenceWords = sentences.map(wordCount)
  const pSum = paragraphWords.reduce((a, b) => a + b, 0)
  const sSum = sentenceWords.reduce((a, b) => a + b, 0)
  return {
    paragraphCount: paragraphs.length,
    sentenceCount: sentences.length,
    avgParagraphWords: paragraphs.length === 0 ? 0 : Math.round((pSum / paragraphs.length) * 10) / 10,
    avgSentenceWords: sentences.length === 0 ? 0 : Math.round((sSum / sentences.length) * 10) / 10,
    medianParagraphWords: median(paragraphWords),
    medianSentenceWords: median(sentenceWords),
  }
}

function extractNumbering(body: string): StyleNumberingPattern {
  const counts: Record<string, number> = {}
  for (const match of body.matchAll(NUMBERING_RE)) {
    const raw = (match[1] ?? "").trim()
    if (raw === "") continue
    counts[raw] = (counts[raw] ?? 0) + 1
  }
  const styles = Object.keys(counts).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0)).slice(0, 24)
  return { styles, counts }
}

function extractOpenClose(body: string): StyleOpenClosePattern {
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")
  const openings: string[] = []
  const closings: string[] = []
  if (lines.length > 0) {
    const open = normaliseShape(lines[0]!)
    if (open !== "") openings.push(open)
  }
  for (const line of lines.slice(-4)) {
    const shape = normaliseShape(line)
    if (shape !== "" && !closings.includes(shape)) closings.push(shape)
  }
  return { openings: openings.slice(0, 6), closings: closings.slice(0, 6) }
}

function maskedSample(body: string): string | null {
  const firstPara = body.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p !== "") ?? ""
  if (firstPara === "") return null
  const masked = maskOutboundPII(firstPara).masked
  return masked.length > 400 ? `${masked.slice(0, 397)}…` : masked
}

export function extractStyleFeatures(body: string): StyleFeatureBundle {
  return {
    headingOrder: extractHeadingOrder(body),
    lengths: extractLengths(body),
    numbering: extractNumbering(body),
    openClose: extractOpenClose(body),
    sampleExcerpt: maskedSample(body),
  }
}

function mergeHeadingOrders(parts: string[][]): string[] {
  const freq = new Map<string, { label: string; score: number }>()
  for (const list of parts) {
    for (let i = 0; i < list.length; i++) {
      const label = list[i]!
      const key = label.toLowerCase()
      const row = freq.get(key)
      if (row) row.score += list.length - i
      else freq.set(key, { label, score: list.length - i })
    }
  }
  return [...freq.values()].sort((a, b) => b.score - a.score).map((r) => r.label).slice(0, 40)
}

function mergeLengths(parts: StyleLengthStats[]): StyleLengthStats {
  let paragraphs = 0
  let sentences = 0
  let pWords = 0
  let sWords = 0
  const pMedians: number[] = []
  const sMedians: number[] = []
  for (const row of parts) {
    paragraphs += row.paragraphCount
    sentences += row.sentenceCount
    pWords += row.avgParagraphWords * row.paragraphCount
    sWords += row.avgSentenceWords * row.sentenceCount
    if (row.paragraphCount > 0) pMedians.push(row.medianParagraphWords)
    if (row.sentenceCount > 0) sMedians.push(row.medianSentenceWords)
  }
  return {
    paragraphCount: paragraphs,
    sentenceCount: sentences,
    avgParagraphWords: paragraphs === 0 ? 0 : Math.round((pWords / paragraphs) * 10) / 10,
    avgSentenceWords: sentences === 0 ? 0 : Math.round((sWords / sentences) * 10) / 10,
    medianParagraphWords: median(pMedians),
    medianSentenceWords: median(sMedians),
  }
}

function mergeNumbering(parts: StyleNumberingPattern[]): StyleNumberingPattern {
  const counts: Record<string, number> = {}
  for (const row of parts) {
    for (const [k, v] of Object.entries(row.counts)) counts[k] = (counts[k] ?? 0) + v
  }
  const styles = Object.keys(counts).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0)).slice(0, 24)
  return { styles, counts }
}

function mergeOpenClose(parts: StyleOpenClosePattern[]): StyleOpenClosePattern {
  const openings: string[] = []
  const closings: string[] = []
  for (const row of parts) {
    for (const o of row.openings) if (!openings.includes(o)) openings.push(o)
    for (const c of row.closings) if (!closings.includes(c)) closings.push(c)
  }
  return { openings: openings.slice(0, 12), closings: closings.slice(0, 12) }
}

export function mergeStyleFeatures(bundles: StyleFeatureBundle[]): StyleFeatureBundle {
  if (bundles.length === 0) {
    return {
      headingOrder: [],
      lengths: extractLengths(""),
      numbering: { styles: [], counts: {} },
      openClose: { openings: [], closings: [] },
      sampleExcerpt: null,
    }
  }
  const sample = bundles.find((b) => b.sampleExcerpt)?.sampleExcerpt ?? null
  return {
    headingOrder: mergeHeadingOrders(bundles.map((b) => b.headingOrder)),
    lengths: mergeLengths(bundles.map((b) => b.lengths)),
    numbering: mergeNumbering(bundles.map((b) => b.numbering)),
    openClose: mergeOpenClose(bundles.map((b) => b.openClose)),
    sampleExcerpt: sample,
  }
}