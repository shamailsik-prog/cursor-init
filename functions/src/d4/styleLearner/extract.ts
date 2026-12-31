/**
 * Deterministic aggregate style features from draft body text. Bodies are not stored; no free text on output.
 */
import type {
  StyleFeatureBundle,
  StyleLengthStats,
  StyleNumberingPattern,
  StyleOpenClosePattern,
} from "./types"
import {
  classifyClosingLine,
  classifyNumberingToken,
  classifyOpeningLine,
  headingSlotId,
  type ClosingSlot,
  type NumberingStyle,
  type OpeningSlot,
} from "./vocabulary"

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

function extractHeadingOrder(body: string): string[] {
  const seen = new Set<string>()
  const order: string[] = []
  let otherUsed = false
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "") continue
    const m = HEADING_RE.exec(trimmed)
    if (!m) continue
    const label = m[1]!.replace(/\s+/g, " ").trim()
    const slot = headingSlotId(label)
    if (slot === "other") {
      if (otherUsed) continue
      otherUsed = true
    } else if (seen.has(slot)) continue
    seen.add(slot)
    order.push(slot)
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
  const counts: Partial<Record<NumberingStyle, number>> = {}
  for (const match of body.matchAll(NUMBERING_RE)) {
    const raw = (match[1] ?? "").trim()
    if (raw === "") continue
    const style = classifyNumberingToken(raw)
    counts[style] = (counts[style] ?? 0) + 1
  }
  const styles = (Object.keys(counts) as NumberingStyle[]).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0))
  return { styles, counts: counts as Record<NumberingStyle, number> }
}

function uniqueSlots<T extends string>(items: T[], limit: number): T[] {
  const out: T[] = []
  for (const item of items) {
    if (!out.includes(item)) out.push(item)
    if (out.length >= limit) break
  }
  return out
}

function extractOpenClose(body: string): StyleOpenClosePattern {
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")
  const openings: OpeningSlot[] = []
  const closings: ClosingSlot[] = []
  if (lines.length > 0) openings.push(classifyOpeningLine(lines[0]!))
  for (const line of lines.slice(-4)) closings.push(classifyClosingLine(line))
  return {
    openingSlots: uniqueSlots(openings, 6),
    closingSlots: uniqueSlots(closings, 6),
  }
}

export function extractStyleFeatures(body: string): StyleFeatureBundle {
  return {
    headingOrder: extractHeadingOrder(body),
    lengths: extractLengths(body),
    numbering: extractNumbering(body),
    openClose: extractOpenClose(body),
  }
}

function mergeHeadingOrders(parts: string[][]): string[] {
  const freq = new Map<string, number>()
  for (const list of parts) {
    for (let i = 0; i < list.length; i++) {
      const slot = list[i]!
      freq.set(slot, (freq.get(slot) ?? 0) + list.length - i)
    }
  }
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([slot]) => slot).slice(0, 40)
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
  const counts: Partial<Record<NumberingStyle, number>> = {}
  for (const row of parts) {
    for (const [k, v] of Object.entries(row.counts)) {
      const style = k as NumberingStyle
      counts[style] = (counts[style] ?? 0) + (v ?? 0)
    }
  }
  const styles = (Object.keys(counts) as NumberingStyle[]).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0))
  return { styles, counts: counts as Record<NumberingStyle, number> }
}

function mergeOpenClose(parts: StyleOpenClosePattern[]): StyleOpenClosePattern {
  const openings: OpeningSlot[] = []
  const closings: ClosingSlot[] = []
  for (const row of parts) {
    for (const o of row.openingSlots) if (!openings.includes(o)) openings.push(o)
    for (const c of row.closingSlots) if (!closings.includes(c)) closings.push(c)
  }
  return {
    openingSlots: openings.slice(0, 12),
    closingSlots: closings.slice(0, 12),
  }
}

export function mergeStyleFeatures(bundles: StyleFeatureBundle[]): StyleFeatureBundle {
  if (bundles.length === 0) {
    return {
      headingOrder: [],
      lengths: extractLengths(""),
      numbering: { styles: [], counts: {} },
      openClose: { openingSlots: [], closingSlots: [] },
    }
  }
  return {
    headingOrder: mergeHeadingOrders(bundles.map((b) => b.headingOrder)),
    lengths: mergeLengths(bundles.map((b) => b.lengths)),
    numbering: mergeNumbering(bundles.map((b) => b.numbering)),
    openClose: mergeOpenClose(bundles.map((b) => b.openClose)),
  }
}