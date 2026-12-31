import { createHash } from "node:crypto"

/** Canonical text for duplicate detection: lowercase, collapsed whitespace. */
export function normalizeJudgmentText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}

export function judgmentTextHash(text: string): string {
  return createHash("sha256").update(normalizeJudgmentText(text), "utf8").digest("hex")
}
