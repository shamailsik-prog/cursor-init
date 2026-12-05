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
