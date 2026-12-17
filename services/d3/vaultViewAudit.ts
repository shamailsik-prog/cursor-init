import type { AuditEntry } from "@/platform/spine/store"
import { timestampFromMillis } from "@/platform/persistence/firestoreDbModular"

/**
 * A download audit carries occurredAt. The memory log keeps the clock as a number.
 * The Firestore write stores a Timestamp, which is what vault history orders on.
 * The field stays off AuditEntry so the spine line budgets are unchanged.
 */
export function withVaultViewOccurredAt(row: AuditEntry, persist: "memory" | "firestore"): AuditEntry {
  const at = typeof row.at === "number" ? row.at : Date.now()
  const occurredAt = persist === "firestore" ? timestampFromMillis(at) : at
  return { ...row, at, occurredAt } as AuditEntry
}
