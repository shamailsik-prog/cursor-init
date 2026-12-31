import { CHUNK_CHARS, CHUNK_OVERLAP, MAX_CHUNKS, MAX_KEYWORDS, MIN_TOKEN } from "./types"

const STOP = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "are",
  "was",
  "were",
  "been",
  "have",
  "has",
  "had",
  "not",
  "but",
  "his",
  "her",
  "its",
  "their",
  "they",
  "them",
  "she",
  "him",
  "who",
  "which",
  "into",
  "upon",
  "also",
  "than",
  "then",
  "such",
  "shall",
  "will",
  "may",
  "can",
  "any",
  "all",
  "each",
  "other",
  "only",
  "over",
  "under",
  "between",
  "within",
  "without",
  "about",
  "after",
  "before",
  "where",
  "when",
  "what",
  "how",
])

/** Lowercase alphanumerics of length >= 3, stopwords dropped, first MAX_KEYWORDS unique. */
export function keywordsOf(text: string, cap = MAX_KEYWORDS): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const lower = text.toLowerCase()
  let token = ""
  const push = () => {
    if (token.length >= MIN_TOKEN && !STOP.has(token) && !seen.has(token) && out.length < cap) {
      seen.add(token)
      out.push(token)
    }
    token = ""
  }
  for (let i = 0; i < lower.length && out.length < cap; i += 1) {
    const code = lower.charCodeAt(i)
    const ok = (code >= 97 && code <= 122) || (code >= 48 && code <= 57)
    if (ok) token += lower[i] ?? ""
    else push()
  }
  push()
  return out
}

export type TextChunk = { index: number; text: string; keywords: string[] }

/** Bounded overlapping windows. Empty text yields no chunks. */
export function chunkText(text: string): TextChunk[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  const step = CHUNK_CHARS - CHUNK_OVERLAP
  const chunks: TextChunk[] = []
  let start = 0
  let index = 0
  while (start < trimmed.length && index < MAX_CHUNKS) {
    const end = Math.min(trimmed.length, start + CHUNK_CHARS)
    const slice = trimmed.slice(start, end).trim()
    if (slice) {
      chunks.push({ index, text: slice, keywords: keywordsOf(slice) })
      index += 1
    }
    if (end >= trimmed.length) break
    start += step > 0 ? step : CHUNK_CHARS
  }
  return chunks
}
