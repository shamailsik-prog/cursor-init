/**
 * Optional AI mapping hints. Every call that would leave the process is gated
 * by the P1 provider table and minimisation check. Tests clear provider keys.
 * This slice does not open a new P1 spend path: without a test seam the
 * deterministic rule map is used.
 */

import { assertMinimised, providerAllowedFor } from "@/platform/p1/providerPolicy"
import { providerKeysPresent } from "@/platform/p1/providerKeyGuard"
import type { Classification } from "@/platform/p1/types"
import { isClauseTypeId, type ClauseTypeId } from "../contractMaker/clauseLibrary"

export type MappingHint = { index: number; clauseTypeId: ClauseTypeId }

let testHints: MappingHint[] | null = null

/** Test-only. Refused in production. */
export function setReviewAiHintsForTests(hints: MappingHint[] | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setReviewAiHintsForTests is test-only")
  testHints = hints
}

export function clearReviewProviderKeysForTests(env: NodeJS.ProcessEnv = process.env): void {
  if (process.env.NODE_ENV === "production") throw new Error("clearReviewProviderKeysForTests is test-only")
  for (const name of [
    "AI_GATEWAY_API_KEY",
    "VERCEL_AI_GATEWAY_API_KEY",
    "OPENAI_API_KEY",
    "AZURE_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "MISTRAL_API_KEY",
    "COHERE_API_KEY",
    "TOGETHER_AI_API_KEY",
    "TOGETHER_API_KEY",
    "PERPLEXITY_API_KEY",
    "XAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "FIREWORKS_API_KEY",
    "OPENROUTER_API_KEY",
    "REPLICATE_API_TOKEN",
    "ELEVENLABS_API_KEY",
    "DEEPL_AUTH_KEY",
  ]) {
    delete env[name]
  }
}

/**
 * Returns provider hints only when a test seam is set AND the P1 table would
 * allow a minimised headings-only payload. Otherwise the rule-based map stands.
 */
export function optionalMappingHints(input: {
  headings: readonly string[]
  classification: Classification
  useAi: boolean
}): { source: "provider" | "rule_fallback"; hints: MappingHint[] } {
  if (!input.useAi) return { source: "rule_fallback", hints: [] }
  if (providerKeysPresent().length === 0) return { source: "rule_fallback", hints: [] }
  const allowed = providerAllowedFor("openai", input.classification)
  if (!allowed.allowed) return { source: "rule_fallback", hints: [] }
  const headings = input.headings.map((h) => h.slice(0, 80)).join("\n")
  const minimised = assertMinimised({ body: headings, metadata: { purpose: "contract_review_clause_map" } }, undefined)
  if (!minimised) return { source: "rule_fallback", hints: [] }
  if (!testHints) return { source: "rule_fallback", hints: [] }
  const hints = testHints.filter((row) => Number.isInteger(row.index) && row.index >= 0 && isClauseTypeId(row.clauseTypeId))
  return { source: "provider", hints }
}

export function applyHints<T extends { index: number; clauseTypeId: ClauseTypeId | null; mappingSource: "heading" | "body" | "unmapped" }>(
  clauses: T[],
  hints: readonly MappingHint[]
): T[] {
  if (hints.length === 0) return clauses
  const byIndex = new Map(hints.map((h) => [h.index, h.clauseTypeId]))
  return clauses.map((clause) => {
    const hinted = byIndex.get(clause.index)
    if (!hinted || clause.mappingSource === "heading") return clause
    return { ...clause, clauseTypeId: hinted, mappingSource: "body" }
  })
}
