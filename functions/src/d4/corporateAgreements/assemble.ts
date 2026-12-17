/**
 * L12.1 / L13.3 assembly helpers. Clause text comes from Module 25 seeds or
 * Module 30 firm templates. Schedule scaffolding is labelled synthetic sample.
 */

import { requireSupportedDraftBody } from "@/services/d4-2/draftCharset"
import {
  SYNTHETIC_SAMPLE_BANNER,
  ensureVerificationLabel,
  getClauseType,
  type ClauseTypeId,
} from "../contractMaker/clauseLibrary"
import { appendScheduleBlock, assembleContract, instrumentFormOf, type AssembledClause } from "../contractMaker/assemble"
import type { ContractClauseSlot } from "../contractMaker/ops"
import { latestFirmClauseTemplate } from "../templatesEngine/ops"
import { renderTemplate } from "../templatesEngine/render"
import type { Classification } from "@/platform/p1/types"
import type { Caller } from "../../p5/auth"
import { GAP_PREFIX, getScheduleTemplate, type AgreementType, type ScheduleId } from "./catalogue"
import { detectGaps, defaultTitle, resolveClauseTypeIds, resolveScheduleIds, variablesForRender, type BriefInput } from "./gaps"

function charsetBody(text: string): string {
  return requireSupportedDraftBody(text)
}

export type AssembledAgreement = {
  title: string
  contractTypeId: AgreementType["contractTypeId"]
  clauseTypeIds: ClauseTypeId[]
  scheduleIds: ScheduleId[]
  variables: Record<string, string>
  slots: ContractClauseSlot[]
  schedules: Array<{ id: ScheduleId; heading: string; body: string }>
  assembledBody: string
  gaps: ReturnType<typeof detectGaps>
}

function finishBody(text: string, firm: boolean): string {
  return firm ? ensureVerificationLabel(text) : text
}

export async function renderClauseSlots(
  caller: Caller,
  clauseTypeIds: readonly ClauseTypeId[],
  values: Record<string, string>,
  accessCeiling: Classification
): Promise<ContractClauseSlot[]> {
  const slots: ContractClauseSlot[] = []
  for (const clauseTypeId of clauseTypeIds) {
    const type = getClauseType(clauseTypeId)
    if (!type) continue
    const firm = await latestFirmClauseTemplate(caller.firmId, clauseTypeId, accessCeiling)
    if (firm && (firm.clauseTypeId === clauseTypeId || firm.clauseTypeId === null)) {
      const schema = firm.variables.length > 0 ? firm.variables : type.variables
      const rendered = renderTemplate(firm.body, schema, values)
      if (rendered.ok) {
        slots.push({
          clauseTypeId,
          heading: type.name,
          body: charsetBody(finishBody(rendered.text, true)),
          provenanceKind: "firm_template",
          templateId: firm.templateId,
          templateVersion: firm.version,
          sourceClassification: firm.classification,
        })
        continue
      }
    }
    const seed = renderTemplate(type.syntheticBody, type.variables, values)
    const body = seed.ok ? seed.text : `${SYNTHETIC_SAMPLE_BANNER}\n\n${values[type.variables[0]?.name ?? "partyA"] ?? ""}`
    slots.push({
      clauseTypeId,
      heading: type.name,
      body: charsetBody(body),
      provenanceKind: "synthetic_seed",
      templateId: null,
      templateVersion: null,
      sourceClassification: null,
    })
  }
  return slots
}

export function renderSchedules(
  scheduleIds: readonly ScheduleId[],
  values: Record<string, string>
): Array<{ id: ScheduleId; heading: string; body: string }> {
  const out: Array<{ id: ScheduleId; heading: string; body: string }> = []
  for (const id of scheduleIds) {
    const schedule = getScheduleTemplate(id)
    if (!schedule) continue
    const rendered = renderTemplate(schedule.syntheticBody, schedule.variables, values)
    const body = rendered.ok ? rendered.text : schedule.syntheticBody
    out.push({ id, heading: schedule.name, body: charsetBody(body) })
  }
  return out
}

function filledBriefValue(value: string | undefined): boolean {
  return Boolean(value) && !value!.startsWith(GAP_PREFIX)
}

/** Echo brief facts the Module 25 seeds do not interpolate. */
export function appendBriefRecord(text: string, variables: Record<string, string>): string {
  const parts = [text.trim()]
  if (filledBriefValue(variables.keyTerms)) {
    parts.push("", "KEY COMMERCIAL TERMS (from the brief)", "Source: the matter brief. Not a sourced clause.", variables.keyTerms)
  }
  if (filledBriefValue(variables.governingLaw)) {
    parts.push(
      "",
      "GOVERNING LAW RECORDED ON THE BRIEF",
      `${variables.governingLaw}. Whether this displaces the governing-law clause above is for counsel. [REQUIRES VERIFICATION]`
    )
  }
  if (filledBriefValue(variables.disputeForum)) {
    parts.push(
      "",
      "DISPUTE FORUM RECORDED ON THE BRIEF",
      `${variables.disputeForum}. Distinct from any arbitration seat. [REQUIRES VERIFICATION]`
    )
  }
  return parts.join("\n").trim() + "\n"
}

export function joinAgreement(
  title: string,
  slots: readonly ContractClauseSlot[],
  schedules: readonly { heading: string; body: string }[],
  contractTypeId: string,
  variables: Record<string, string> = {}
): string {
  const clauses: AssembledClause[] = slots.map((s) => ({
    clauseTypeId: s.clauseTypeId,
    heading: s.heading,
    body: s.body,
    provenance: { kind: s.provenanceKind, templateId: s.templateId, templateVersion: s.templateVersion },
  }))
  let text = assembleContract(title, clauses, instrumentFormOf(contractTypeId))
  text = appendScheduleBlock(text, schedules)
  return appendBriefRecord(text, variables)
}

export async function assembleFromBriefInput(
  caller: Caller,
  type: AgreementType,
  brief: BriefInput,
  accessCeiling: Classification
): Promise<AssembledAgreement> {
  const gaps = detectGaps(brief)
  const variables = variablesForRender(brief, gaps)
  const clauseTypeIds = resolveClauseTypeIds(brief)
  const scheduleIds = resolveScheduleIds(brief)
  const slots = await renderClauseSlots(caller, clauseTypeIds, variables, accessCeiling)
  const schedules = renderSchedules(scheduleIds, variables)
  const title = defaultTitle(brief)
  const assembledBody = joinAgreement(title, slots, schedules, type.contractTypeId, variables)
  return {
    title,
    contractTypeId: type.contractTypeId,
    clauseTypeIds,
    scheduleIds,
    variables,
    slots,
    schedules,
    assembledBody,
    gaps,
  }
}
