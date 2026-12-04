import { getChecklistForType, type Produced } from "../src/d4/checklist"

/** A real ISO instant the checklist accepts. */
const AT = "2026-11-24T00:00:00.000Z"

/**
 * A `filingProduced` that closes every mandatory item of a known filing profile.
 * Undefined when the type has no filing checklist, so an approval of that type sends nothing.
 */
export function completeFilingProduced(documentTypeId: unknown, by = "partner"): Produced | undefined {
  if (typeof documentTypeId !== "string") return undefined
  const checklist = getChecklistForType(documentTypeId)
  if (!checklist.known) return undefined
  return {
    manualTicks: checklist.items
      .filter((item) => item.mandatory)
      .map((item) => ({ itemId: item.id, by, at: AT })),
  }
}
