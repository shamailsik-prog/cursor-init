/**
 * L13.3 gap detection: every missing brief field becomes a placeholder and a
 * checklist row. Assembly still proceeds. Seed text stays labelled synthetic.
 */

import { getClauseType, type ClauseTypeId } from "../contractMaker/clauseLibrary"
import {
  gapPlaceholder,
  getAgreementType,
  getScheduleTemplate,
  type AgreementGap,
  type AgreementTypeId,
  type BriefFieldId,
  type ScheduleId,
} from "./catalogue"

export type BriefInput = {
  agreementTypeId: AgreementTypeId
  title?: string
  partyA?: string
  partyB?: string
  partyAAddress?: string
  partyBAddress?: string
  effectiveDate?: string
  governingCity?: string
  governingLaw?: string
  disputeForum?: string
  consideration?: string
  keyTerms?: string
  recitalFacts?: string
  paymentAmount?: string
  currency?: string
  termLength?: string
  warrantySet?: string
  conditionsPrecedent?: string
  includeOptionalClauseTypeIds?: ClauseTypeId[]
  includeScheduleIds?: ScheduleId[]
}

const FIELD_LABEL: Record<BriefFieldId, string> = {
  partyA: "First party legal name",
  partyB: "Second party legal name",
  partyAAddress: "First party address",
  partyBAddress: "Second party address",
  effectiveDate: "Effective date",
  governingCity: "Governing city / forum city",
  governingLaw: "Governing law",
  disputeForum: "Dispute forum / arbitration seat",
  consideration: "Consideration",
  keyTerms: "Key commercial terms",
  recitalFacts: "Recital facts from the matter",
  paymentAmount: "Payment amount",
  currency: "Currency",
  termLength: "Term",
  warrantySet: "Warranty heads",
  conditionsPrecedent: "Conditions precedent",
}

export function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === ""
}

export function present(value: string | undefined): boolean {
  return !blank(value)
}

function fieldOf(brief: BriefInput, field: BriefFieldId): string | undefined {
  return brief[field]
}

export function resolveClauseTypeIds(brief: BriefInput): ClauseTypeId[] {
  const type = getAgreementType(brief.agreementTypeId)
  if (!type) return []
  const out: ClauseTypeId[] = [...type.requiredClauseTypeIds]
  const optional = new Set(brief.includeOptionalClauseTypeIds ?? [])
  for (const id of type.optionalClauseTypeIds) {
    if (optional.has(id) && !out.includes(id)) out.push(id)
  }
  for (const cond of type.conditionalClauses) {
    if (present(fieldOf(brief, cond.whenField)) && !out.includes(cond.clauseTypeId)) out.push(cond.clauseTypeId)
  }
  return out
}

export function resolveScheduleIds(brief: BriefInput): ScheduleId[] {
  const type = getAgreementType(brief.agreementTypeId)
  if (!type) return []
  const requested = new Set(brief.includeScheduleIds ?? type.defaultScheduleIds)
  const allowed = new Set([...type.defaultScheduleIds, ...type.optionalScheduleIds])
  return [...requested].filter((id) => allowed.has(id))
}

export function detectGaps(brief: BriefInput): AgreementGap[] {
  const type = getAgreementType(brief.agreementTypeId)
  if (!type) return []
  const gaps: AgreementGap[] = []
  const seen = new Set<string>()
  const push = (field: string, severity: "required" | "optional", message: string, clauseTypeId: ClauseTypeId | null) => {
    if (seen.has(field)) return
    seen.add(field)
    gaps.push({ field, severity, message, clauseTypeId, placeholder: gapPlaceholder(field) })
  }

  for (const field of type.requiredFields) {
    if (blank(fieldOf(brief, field))) {
      push(field, "required", `${FIELD_LABEL[field]} is not on the brief`, null)
    }
  }
  for (const field of type.optionalFields) {
    if (blank(fieldOf(brief, field))) {
      push(field, "optional", `${FIELD_LABEL[field]} is not on the brief`, null)
    }
  }

  for (const clauseTypeId of resolveClauseTypeIds(brief)) {
    const clause = getClauseType(clauseTypeId)
    if (!clause) continue
    for (const variable of clause.variables) {
      if (!variable.required) continue
      const value = fieldOf(brief, variable.name as BriefFieldId)
      if (blank(value) && !seen.has(variable.name)) {
        push(variable.name, "required", `${variable.description} is required to render ${clause.name}`, clauseTypeId)
      }
    }
  }

  for (const scheduleId of resolveScheduleIds(brief)) {
    const schedule = getScheduleTemplate(scheduleId)
    if (!schedule) continue
    for (const variable of schedule.variables) {
      if (!variable.required) continue
      if (blank(fieldOf(brief, variable.name as BriefFieldId))) {
        push(variable.name, "required", `${variable.description} is required for ${schedule.name}`, null)
      }
    }
  }
  return gaps
}

/**
 * Matter facts plus [[GAP: field]] stand-ins so Module 30 can render without
 * failing closed on a missing required variable. Gaps stay visible in the body.
 */
export function variablesForRender(brief: BriefInput, gaps: readonly AgreementGap[]): Record<string, string> {
  const values: Record<string, string> = {}
  const fields: BriefFieldId[] = [
    "partyA",
    "partyB",
    "partyAAddress",
    "partyBAddress",
    "effectiveDate",
    "governingCity",
    "governingLaw",
    "disputeForum",
    "consideration",
    "keyTerms",
    "recitalFacts",
    "paymentAmount",
    "currency",
    "termLength",
    "warrantySet",
    "conditionsPrecedent",
  ]
  for (const field of fields) {
    const value = fieldOf(brief, field)
    if (present(value)) values[field] = value!.trim()
  }
  if (present(brief.governingCity) && blank(brief.disputeForum)) {
    values.arbitrationSeat = brief.governingCity!.trim()
  } else if (present(brief.disputeForum)) {
    values.arbitrationSeat = brief.disputeForum!.trim()
  }
  for (const gap of gaps) {
    if (values[gap.field] === undefined) values[gap.field] = gap.placeholder
  }
  if (values.governingCity === undefined) values.governingCity = gapPlaceholder("governingCity")
  if (values.partyA === undefined) values.partyA = gapPlaceholder("partyA")
  if (values.partyB === undefined) values.partyB = gapPlaceholder("partyB")
  if (values.effectiveDate === undefined) values.effectiveDate = gapPlaceholder("effectiveDate")
  return values
}

export function defaultTitle(brief: BriefInput): string {
  if (present(brief.title)) return brief.title!.trim()
  const type = getAgreementType(brief.agreementTypeId)
  const a = present(brief.partyA) ? brief.partyA!.trim() : "First Party"
  const b = present(brief.partyB) ? brief.partyB!.trim() : "Second Party"
  return `${type?.name ?? "Agreement"} — ${a} and ${b}`
}
