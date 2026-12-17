/**
 * L12.1 Corporate Agreements Engine — structured template sets on top of
 * Module 25 (clause library) and Module 30 (templates engine).
 *
 * Clause bodies are never invented here. Assembly pulls Module 25 seed text
 * (labelled synthetic samples) or a partner-approved firm template. Schedule
 * scaffolding in this file is the same: labelled synthetic samples only.
 * Every Pakistani-law reference is marked [REQUIRES VERIFICATION].
 */

import {
  SYNTHETIC_SAMPLE_BANNER,
  getContractType,
  type ClauseTypeId,
  type ContractTypeId,
} from "../contractMaker/clauseLibrary"
import type { TemplateVariable } from "../templatesEngine/render"

export const GAP_PREFIX = "[[GAP: "
export const GAP_SUFFIX = "]]"

export type AgreementTypeId =
  | "spa"
  | "sha"
  | "jv"
  | "services_msa"
  | "nda"
  | "loan_facility"
  | "employment"
  | "lease"
  | "distribution"

export type ScheduleId = "warranty" | "disclosure" | "conditions_precedent" | "shares" | "assets" | "property"

export type BriefFieldId =
  | "partyA"
  | "partyB"
  | "partyAAddress"
  | "partyBAddress"
  | "effectiveDate"
  | "governingCity"
  | "governingLaw"
  | "disputeForum"
  | "consideration"
  | "keyTerms"
  | "recitalFacts"
  | "paymentAmount"
  | "currency"
  | "termLength"
  | "warrantySet"
  | "conditionsPrecedent"

export type AgreementGap = {
  field: string
  severity: "required" | "optional"
  message: string
  clauseTypeId: ClauseTypeId | null
  placeholder: string
}

export type ScheduleTemplate = {
  id: ScheduleId
  name: string
  description: string
  variables: readonly TemplateVariable[]
  /** Labelled synthetic sample. Never presented as sourced law. */
  syntheticBody: string
}

export type ConditionalClause = {
  clauseTypeId: ClauseTypeId
  whenField: BriefFieldId
}

export type AgreementType = {
  id: AgreementTypeId
  name: string
  description: string
  contractTypeId: ContractTypeId
  requiredClauseTypeIds: readonly ClauseTypeId[]
  optionalClauseTypeIds: readonly ClauseTypeId[]
  conditionalClauses: readonly ConditionalClause[]
  requiredFields: readonly BriefFieldId[]
  optionalFields: readonly BriefFieldId[]
  defaultScheduleIds: readonly ScheduleId[]
  optionalScheduleIds: readonly ScheduleId[]
}

const v = (name: string, required: boolean, description: string): TemplateVariable => ({ name, required, description })

function sample(paragraphs: string[]): string {
  return `${SYNTHETIC_SAMPLE_BANNER}\n\n${paragraphs.join("\n\n")}`
}

const BRIEF_COMMON: readonly BriefFieldId[] = [
  "partyA",
  "partyB",
  "effectiveDate",
  "governingCity",
  "governingLaw",
  "disputeForum",
  "consideration",
  "keyTerms",
  "recitalFacts",
]

export const SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
  {
    id: "warranty",
    name: "Warranty schedule",
    description: "Seller / party warranties schedule (style only)",
    variables: [
      v("partyA", true, "Warrantor"),
      v("partyB", true, "Beneficiary"),
      v("warrantySet", false, "Warranty heads recorded on the matter"),
      v("effectiveDate", true, "Date"),
    ],
    syntheticBody: sample([
      "SCHEDULE — WARRANTIES",
      "This schedule is a labelled synthetic sample. Facts must come from the matter. It is not a sourced warranty set.",
      "{{partyA}} warrants to {{partyB}} as at {{effectiveDate}} the capacity and authority recorded on the matter.",
      "{{#if warrantySet}}The warranty heads recorded on the matter are: {{warrantySet}}.{{/if}}{{#unless warrantySet}}[[GAP: warrantySet]] — warranty heads are not on the brief.{{/unless}}",
      "Whether any warranty is implied by the Contract Act 1872 [REQUIRES VERIFICATION] or by the Companies Act 2017 [REQUIRES VERIFICATION] is for counsel on the facts. No section is stated.",
    ]),
  },
  {
    id: "disclosure",
    name: "Disclosure schedule",
    description: "Qualifications against warranties (style only)",
    variables: [v("partyA", true, "Disclosing party"), v("partyB", true, "Recipient"), v("keyTerms", false, "Disclosures recorded on the matter")],
    syntheticBody: sample([
      "SCHEDULE — DISCLOSURES",
      "{{partyA}} discloses to {{partyB}} the facts recorded on the matter. This schedule qualifies the warranties only to the extent those facts are set out here.",
      "{{#if keyTerms}}Disclosures recorded on the brief: {{keyTerms}}.{{/if}}{{#unless keyTerms}}[[GAP: keyTerms]] — no disclosure particulars are on the brief.{{/unless}}",
      "Stamp duty on any annexed instrument is a question under the Stamp Act 1899 [REQUIRES VERIFICATION]. No article is stated.",
    ]),
  },
  {
    id: "conditions_precedent",
    name: "Conditions precedent schedule",
    description: "CP list (style only)",
    variables: [
      v("partyA", true, "First party"),
      v("partyB", true, "Second party"),
      v("conditionsPrecedent", false, "CPs recorded on the matter"),
      v("effectiveDate", true, "Target date"),
    ],
    syntheticBody: sample([
      "SCHEDULE — CONDITIONS PRECEDENT",
      "Completion is subject to the conditions recorded on the matter, to be satisfied or waived in writing on or before {{effectiveDate}} unless the parties record a different date.",
      "{{#if conditionsPrecedent}}Conditions recorded on the brief: {{conditionsPrecedent}}.{{/if}}{{#unless conditionsPrecedent}}[[GAP: conditionsPrecedent]] — no conditions precedent are on the brief.{{/unless}}",
      "Any SECP filing, consent or exemption [REQUIRES VERIFICATION] named as a condition is for counsel to confirm against the Companies Act 2017 [REQUIRES VERIFICATION] and the applicable SECP rules [REQUIRES VERIFICATION]. No rule number is stated.",
    ]),
  },
  {
    id: "shares",
    name: "Share schedule",
    description: "Sale shares / share capital (style only)",
    variables: [
      v("partyA", true, "Seller"),
      v("partyB", true, "Buyer"),
      v("consideration", false, "Consideration"),
      v("keyTerms", false, "Share particulars"),
    ],
    syntheticBody: sample([
      "SCHEDULE — SHARES",
      "{{partyA}} agrees to transfer to {{partyB}} the shares recorded on the matter.",
      "{{#if keyTerms}}Share particulars recorded on the brief: {{keyTerms}}.{{/if}}{{#unless keyTerms}}[[GAP: keyTerms]] — share class, number and company are not on the brief.{{/unless}}",
      "Consideration: {{#if consideration}}{{consideration}}{{/if}}{{#unless consideration}}[[GAP: consideration]]{{/unless}}.",
      "Whether the transfer requires an instrument stamped under the Stamp Act 1899 [REQUIRES VERIFICATION], a Companies Act 2017 [REQUIRES VERIFICATION] filing, or an SECP approval [REQUIRES VERIFICATION] is for counsel. No section or form is stated.",
    ]),
  },
  {
    id: "assets",
    name: "Asset schedule",
    description: "Assets / facilities covered (style only)",
    variables: [v("partyA", true, "Owner"), v("partyB", true, "Counterparty"), v("keyTerms", false, "Asset list"), v("consideration", false, "Consideration")],
    syntheticBody: sample([
      "SCHEDULE — ASSETS / FACILITY",
      "The assets or facility recorded on the matter are those {{partyA}} and {{partyB}} have identified.",
      "{{#if keyTerms}}Particulars: {{keyTerms}}.{{/if}}{{#unless keyTerms}}[[GAP: keyTerms]] — asset or facility particulars are not on the brief.{{/unless}}",
      "{{#if consideration}}Consideration / facility amount: {{consideration}}.{{/if}}",
    ]),
  },
  {
    id: "property",
    name: "Property schedule",
    description: "Demised premises (style only)",
    variables: [v("partyA", true, "Lessor"), v("partyB", true, "Lessee"), v("keyTerms", false, "Property description"), v("termLength", false, "Term")],
    syntheticBody: sample([
      "SCHEDULE — PROPERTY",
      "The demised premises are those recorded on the matter as between {{partyA}} and {{partyB}}.",
      "{{#if keyTerms}}Description: {{keyTerms}}.{{/if}}{{#unless keyTerms}}[[GAP: keyTerms]] — the land description is not on the brief and must be copied from the source title.{{/unless}}",
      "{{#if termLength}}Term recorded on the brief: {{termLength}}.{{/if}}",
      "Rent-control, stamp and registration consequences under the Stamp Act 1899 [REQUIRES VERIFICATION] and any applicable provincial statute [REQUIRES VERIFICATION] are for counsel. No section is stated.",
    ]),
  },
]

const CORE_OPEN: readonly ClauseTypeId[] = ["parties", "recitals", "definitions", "interpretation"]
const CORE_CLOSE: readonly ClauseTypeId[] = [
  "governing_law",
  "dispute_resolution_arbitration",
  "notices",
  "entire_agreement",
  "severability",
  "variation",
  "counterparts",
  "stamp_duty",
]

function fromContract(
  id: AgreementTypeId,
  name: string,
  description: string,
  contractTypeId: ContractTypeId,
  extraRequired: readonly ClauseTypeId[],
  extraOptional: readonly ClauseTypeId[],
  extraRequiredFields: readonly BriefFieldId[],
  extraOptionalFields: readonly BriefFieldId[],
  defaultScheduleIds: readonly ScheduleId[],
  optionalScheduleIds: readonly ScheduleId[],
  conditionalClauses: readonly ConditionalClause[] = []
): AgreementType {
  const contract = getContractType(contractTypeId)
  const defaults = contract ? [...contract.defaultClauseTypeIds] : [...CORE_OPEN, ...extraRequired, ...CORE_CLOSE]
  const requiredSet = new Set<ClauseTypeId>([...CORE_OPEN, ...extraRequired, ...CORE_CLOSE])
  const requiredClauseTypeIds = defaults.filter((c) => requiredSet.has(c) || extraRequired.includes(c))
  for (const c of extraRequired) {
    if (!requiredClauseTypeIds.includes(c)) requiredClauseTypeIds.push(c)
  }
  const optionalClauseTypeIds = extraOptional.filter((c) => !requiredClauseTypeIds.includes(c))
  return {
    id,
    name,
    description,
    contractTypeId,
    requiredClauseTypeIds,
    optionalClauseTypeIds,
    conditionalClauses,
    requiredFields: [...BRIEF_COMMON.filter((f) => f !== "keyTerms" && f !== "recitalFacts" && f !== "consideration"), ...extraRequiredFields],
    optionalFields: [...(["keyTerms", "recitalFacts", "consideration", "partyAAddress", "partyBAddress"] as const), ...extraOptionalFields],
    defaultScheduleIds,
    optionalScheduleIds,
  }
}

export const AGREEMENT_TYPES: readonly AgreementType[] = [
  fromContract(
    "spa",
    "Share purchase agreement",
    "SPA with warranties, CPs and share schedule — labelled synthetic sample only",
    "share_purchase_agreement",
    ["consideration", "payment", "conditions_precedent", "warranties", "indemnity", "limitation_of_liability", "confidentiality", "termination", "taxes"],
    ["assignment", "further_assurance", "costs", "insurance", "anti_bribery"],
    ["consideration"],
    ["paymentAmount", "currency", "warrantySet", "conditionsPrecedent"],
    ["shares", "warranty", "conditions_precedent"],
    ["disclosure"]
  ),
  fromContract(
    "sha",
    "Shareholders' agreement",
    "SHA skeleton with optional reserved-matter and lock-in clauses",
    "shareholders_agreement",
    ["consideration", "term", "confidentiality", "termination"],
    ["non_compete", "non_solicitation", "assignment", "further_assurance"],
    [],
    ["termLength"],
    [],
    ["disclosure"],
    [{ clauseTypeId: "non_compete", whenField: "keyTerms" }]
  ),
  fromContract(
    "jv",
    "Joint venture agreement",
    "JV with IP, non-compete and relationship clauses",
    "joint_venture_agreement",
    ["consideration", "term", "intellectual_property", "confidentiality", "termination", "indemnity", "relationship_of_parties"],
    ["non_compete", "non_solicitation", "limitation_of_liability", "insurance"],
    [],
    ["termLength"],
    [],
    ["disclosure", "assets"],
    [{ clauseTypeId: "non_compete", whenField: "keyTerms" }]
  ),
  fromContract(
    "services_msa",
    "Services / master services agreement",
    "MSA / services agreement with IP, data and liability clauses",
    "services_agreement",
    ["consideration", "payment", "term", "intellectual_property", "confidentiality", "limitation_of_liability", "termination"],
    ["data_protection", "anti_bribery", "insurance", "assignment"],
    [],
    ["paymentAmount", "currency", "termLength"],
    [],
    [],
    [{ clauseTypeId: "data_protection", whenField: "keyTerms" }]
  ),
  fromContract(
    "nda",
    "Non-disclosure agreement",
    "NDA from the clause library",
    "nda",
    ["confidentiality", "term", "intellectual_property", "limitation_of_liability"],
    ["non_solicitation", "assignment"],
    [],
    ["termLength"],
    [],
    []
  ),
  fromContract(
    "loan_facility",
    "Loan / facility agreement",
    "Loan or facility with payment, warranties and stamp points unverified",
    "loan_agreement",
    ["consideration", "payment", "term", "warranties", "termination", "taxes"],
    ["insurance", "further_assurance", "costs"],
    ["consideration"],
    ["paymentAmount", "currency", "termLength", "warrantySet"],
    ["assets"],
    ["warranty", "conditions_precedent"]
  ),
  fromContract(
    "employment",
    "Employment agreement",
    "Employment skeleton — labour statute points unverified",
    "employment_agreement",
    ["commencement", "payment", "confidentiality", "intellectual_property", "termination"],
    ["non_compete", "non_solicitation", "data_protection"],
    [],
    ["paymentAmount", "currency", "termLength"],
    [],
    [],
    [{ clauseTypeId: "non_compete", whenField: "keyTerms" }]
  ),
  fromContract(
    "lease",
    "Commercial lease",
    "Lease skeleton — stamp and rent-control points unverified",
    "lease_agreement_commercial",
    ["consideration", "payment", "term", "termination"],
    ["insurance", "assignment"],
    [],
    ["paymentAmount", "currency", "termLength"],
    ["property"],
    []
  ),
  fromContract(
    "distribution",
    "Distribution agreement",
    "Distribution skeleton",
    "distribution_agreement",
    ["consideration", "payment", "term", "intellectual_property", "confidentiality", "termination"],
    ["non_compete", "limitation_of_liability", "anti_bribery"],
    [],
    ["paymentAmount", "currency", "termLength"],
    [],
    ["assets"],
    [{ clauseTypeId: "non_compete", whenField: "keyTerms" }]
  ),
]

const AGREEMENT_BY_ID = new Map(AGREEMENT_TYPES.map((t) => [t.id, t]))
const SCHEDULE_BY_ID = new Map(SCHEDULE_TEMPLATES.map((s) => [s.id, s]))

export function isAgreementTypeId(id: string): id is AgreementTypeId {
  return AGREEMENT_BY_ID.has(id as AgreementTypeId)
}

export function getAgreementType(id: string): AgreementType | null {
  return AGREEMENT_BY_ID.get(id as AgreementTypeId) ?? null
}

export function isScheduleId(id: string): id is ScheduleId {
  return SCHEDULE_BY_ID.has(id as ScheduleId)
}

export function getScheduleTemplate(id: string): ScheduleTemplate | null {
  return SCHEDULE_BY_ID.get(id as ScheduleId) ?? null
}

export function gapPlaceholder(field: string): string {
  return `${GAP_PREFIX}${field}${GAP_SUFFIX}`
}
