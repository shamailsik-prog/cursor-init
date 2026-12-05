/** Shown when the console has no matter to send. The Functions check is unchanged. */
export const COMMITTEE_BRAIN_MATTER_MESSAGE = "Choose a matter before calling Committee Brain."

export type CommitteeBrainMatterGate =
  | { ok: true; matterId: string }
  | { ok: false; message: string }

/** The matter id the user chose, or a block. Blank and non-strings are not a choice. */
export function committeeBrainMatterGate(matterId: unknown): CommitteeBrainMatterGate {
  if (typeof matterId !== "string") return { ok: false, message: COMMITTEE_BRAIN_MATTER_MESSAGE }
  const id = matterId.trim()
  if (id === "") return { ok: false, message: COMMITTEE_BRAIN_MATTER_MESSAGE }
  return { ok: true, matterId: id }
}

export type CommitteeBrainConsoleFields = {
  actorId?: string
  matterId: string
  body: string
  classification: string
  purpose: string
  partyNames: string[]
}

export type CommitteeBrainResultView = {
  status: string
  reason: string | null
  classification: string | null
  text: string | null
  usage: string | null
  outboundBody: string | null
  purpose: string | null
  agent: string
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}

function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * Fields the home console can show for any Committee Brain body.
 * A missing `outbound` (the Functions 200) is a blank mask, not a throw.
 */
export function committeeBrainResultView(value: unknown): CommitteeBrainResultView {
  const record = recordOf(value) ?? {}
  const outbound = recordOf(record.outbound)
  const metadata = outbound ? recordOf(outbound.metadata) : null
  const usage = recordOf(record.usage)
  const inputTokens = usage ? countOf(usage.inputTokens) : null
  const outputTokens = usage ? countOf(usage.outputTokens) : null
  const costMicroUsd = usage ? countOf(usage.costMicroUsd) : null
  const classification = textOf(record.classification) ?? (metadata ? textOf(metadata.classification) : null)
  return {
    status: record.blocked === true ? "Blocked" : record.blocked === false ? "Accepted" : "Response",
    reason: textOf(record.reason),
    classification,
    text: textOf(record.text),
    usage:
      inputTokens !== null && outputTokens !== null && costMicroUsd !== null
        ? `${inputTokens} in / ${outputTokens} out / ${costMicroUsd} micro-USD`
        : null,
    outboundBody: outbound && typeof outbound.body === "string" ? outbound.body : null,
    purpose: metadata ? textOf(metadata.purpose) : null,
    agent: textOf(record.agent) ?? "sikander-ai",
  }
}

/** Body for a console Committee Brain POST. No body when the matter was not chosen. */
export function committeeBrainConsoleBody(input: {
  matterId: unknown
  actorId?: string
  body: string
  classification: string
  purpose: string
  partyNames: string[]
}): { ok: true; body: CommitteeBrainConsoleFields } | { ok: false; message: string } {
  const gate = committeeBrainMatterGate(input.matterId)
  if (!gate.ok) return gate
  return {
    ok: true,
    body: {
      ...(input.actorId !== undefined ? { actorId: input.actorId } : {}),
      matterId: gate.matterId,
      body: input.body,
      classification: input.classification,
      purpose: input.purpose,
      partyNames: input.partyNames,
    },
  }
}
