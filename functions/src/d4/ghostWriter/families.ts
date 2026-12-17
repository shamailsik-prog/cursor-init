/**
 * Module 12 Ghost Writer — the eight drafting families the generate flow offers.
 * Each family binds to one VERIFIED row of data/documentTypes.json (E-15).
 */

import { courtAllowed, getDocumentType } from "../doctypes"

export const DRAFT_FAMILIES = [
  { id: "plaint", label: "Plaint", documentTypeId: "civil_suit" },
  { id: "written_statement", label: "Written statement", documentTypeId: "written_statement_civil" },
  { id: "bail_application", label: "Bail application", documentTypeId: "bail_application_497" },
  { id: "application_cpc", label: "Application under CPC", documentTypeId: "application_151_cpc" },
  { id: "application_crpc", label: "Application under CrPC", documentTypeId: "application_22a_crpc" },
  { id: "legal_notice", label: "Legal notice", documentTypeId: "legal_notice" },
  { id: "reply", label: "Reply", documentTypeId: "response_to_notice" },
  { id: "affidavit", label: "Affidavit", documentTypeId: "affidavit" },
  { id: "memo", label: "Memo", documentTypeId: "case_strategy_memo" },
] as const

export type DraftFamilyId = (typeof DRAFT_FAMILIES)[number]["id"]

const BY_ID = new Map<string, (typeof DRAFT_FAMILIES)[number]>(DRAFT_FAMILIES.map((row) => [row.id, row]))
const BY_DOCTYPE = new Map<string, (typeof DRAFT_FAMILIES)[number]>(DRAFT_FAMILIES.map((row) => [row.documentTypeId, row]))

export function getDraftFamily(id: string): (typeof DRAFT_FAMILIES)[number] | null {
  return BY_ID.get(id) ?? null
}

export function familyForDocumentType(documentTypeId: string): (typeof DRAFT_FAMILIES)[number] | null {
  return BY_DOCTYPE.get(documentTypeId) ?? null
}

export function familySummaries(): Array<{ id: DraftFamilyId; label: string; documentTypeId: string }> {
  return DRAFT_FAMILIES.map((row) => ({ id: row.id, label: row.label, documentTypeId: row.documentTypeId }))
}

/** Families whose verified document type is allowed in this court (CrPC applications stay off High Court matters). */
export function familiesForCourt(courtId: string | undefined): Array<{ id: DraftFamilyId; label: string; documentTypeId: string }> {
  return DRAFT_FAMILIES.filter((row) => {
    const type = getDocumentType(row.documentTypeId)
    return type !== null && courtAllowed(type, courtId)
  }).map((row) => ({ id: row.id, label: row.label, documentTypeId: row.documentTypeId }))
}
