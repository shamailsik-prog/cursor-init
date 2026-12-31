import type { DocumentData } from "firebase-admin/firestore"

/** Product rule: missing `active` means active; only an explicit non-true value deactivates membership. */
export function membershipIsActive(row: DocumentData | undefined): boolean {
  if (!row) return false
  if (!Object.prototype.hasOwnProperty.call(row, "active")) return true
  return row.active === true
}