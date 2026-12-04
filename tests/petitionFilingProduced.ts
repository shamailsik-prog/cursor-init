import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"

/** Closes the petition checklist. Existing approval calls send this; a caller-supplied `by` is not what is stored. */
export const petitionFilingProduced = completeFilingProduced("constitutional_petition_199")

/** Adds the petition checklist to an approval that did not send one. A supplied `filingProduced` is left as-is. */
export function withPetitionChecklist<T>(body: T): T {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return body
  const record = body as Record<string, unknown>
  if (record.action !== "decide_package" || record.decision !== "approve" || record.filingProduced !== undefined) {
    return body
  }
  return { ...record, filingProduced: petitionFilingProduced } as T
}
