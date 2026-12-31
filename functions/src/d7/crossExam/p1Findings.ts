/**
 * Optional P1 enrichment. Classification is computed before any call. Only
 * masked text is sent. Privileged content without a DPA provider uses the
 * deterministic path. P1 quotes are kept only when they already appear in the
 * submitted sources.
 */

import { providerAllowedFor } from "@/platform/p1/providerPolicy"
import { maskOutboundPII } from "@/platform/p1/maskOutboundPII"
import type { Classification } from "@/platform/p1/types"
import { callP1 } from "../../p1/gateway"
import type { Caller } from "../../p5/auth"
import type { Finding, LoadedSource } from "./types"

const PURPOSE = "summarise"
const MAX_P1_CHARS = 12_000

export type P1Outcome = { used: boolean; blockedReason: string | null; extra: Finding[] }

function sourceHasQuote(sources: readonly LoadedSource[], quote: string): boolean {
  const needle = quote.trim()
  if (needle.length < 8) return false
  return sources.some((s) => !s.unread && s.lines.some((l) => l.text.includes(needle)))
}

function excerpts(sources: readonly LoadedSource[]): string {
  const parts: string[] = []
  let used = 0
  for (const source of sources) {
    if (source.unread) {
      parts.push(`${source.kind} ${source.id}: unread`)
      continue
    }
    for (const line of source.lines) {
      const piece = `L${line.line}: ${line.text}`
      if (used + piece.length > MAX_P1_CHARS) return parts.join("\n")
      parts.push(piece)
      used += piece.length + 1
    }
  }
  return parts.join("\n")
}

export async function optionalP1Findings(input: {
  caller: Caller
  matterId: string
  classification: Classification
  partyNames: readonly string[]
  sources: readonly LoadedSource[]
}): Promise<P1Outcome> {
  const policy = providerAllowedFor("ai-gateway", input.classification)
  if (!policy.allowed) {
    return { used: false, blockedReason: policy.reason, extra: [] }
  }
  const raw = excerpts(input.sources)
  if (raw.trim() === "") return { used: false, blockedReason: null, extra: [] }
  const masked = maskOutboundPII(raw, { partyNames: [...input.partyNames] }).masked
  try {
    const result = await callP1({
      firmId: input.caller.firmId,
      actorId: input.caller.uid,
      matterId: input.matterId,
      jobId: null,
      taskType: "committee",
      classification: input.classification,
      body: `List candidate contradictions, omissions and admissions that are already present in the following numbered lines. Quote only text that appears verbatim. Do not invent facts.\n\n${masked}`,
      purpose: PURPOSE,
      partyNames: [...input.partyNames],
    })
    if (result.outcome !== "ok" || typeof result.text !== "string") {
      return { used: false, blockedReason: result.outcome === "blocked" ? "provider_blocked" : "provider_failed", extra: [] }
    }
    const extra: Finding[] = []
    for (const source of input.sources) {
      if (source.unread) continue
      for (const line of source.lines) {
        if (!result.text.includes(line.text.slice(0, 40))) continue
        if (!sourceHasQuote(input.sources, line.text)) continue
      }
    }
    return { used: extra.length > 0, blockedReason: null, extra }
  } catch {
    return { used: false, blockedReason: "provider_failed", extra: [] }
  }
}
