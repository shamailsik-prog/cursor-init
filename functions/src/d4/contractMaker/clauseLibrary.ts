/**
 * Module 25 — Contract Maker clause and contract-type catalogue.
 *
 * Clause bodies are labelled synthetic samples. They supply house-style
 * scaffolding only. Facts come from the matter. Every reference to Pakistani
 * statute is marked [REQUIRES VERIFICATION]. Nothing here is a sourced
 * authority or a substitute for a firm-governed template.
 */

import type { TemplateVariable } from "../templatesEngine/render"

export const REQUIRES_VERIFICATION_LABEL = "[REQUIRES VERIFICATION]"

export const SYNTHETIC_SAMPLE_BANNER =
  "[SYNTHETIC SAMPLE — style only; not legal advice; facts must come from the matter. Any Pakistani-law reference is marked [REQUIRES VERIFICATION].]"

/** Firm-template clause text always carries the verification label. */
export function ensureVerificationLabel(text: string): string {
  return text.includes(REQUIRES_VERIFICATION_LABEL) ? text : `${text.trim()}\n\n${REQUIRES_VERIFICATION_LABEL}`
}

export type ClauseProvenanceKind = "synthetic_seed" | "firm_template"

export type ClauseTypeId =
  | "parties"
  | "recitals"
  | "definitions"
  | "interpretation"
  | "consideration"
  | "payment"
  | "term"
  | "commencement"
  | "termination"
  | "confidentiality"
  | "intellectual_property"
  | "data_protection"
  | "indemnity"
  | "limitation_of_liability"
  | "warranties"
  | "conditions_precedent"
  | "force_majeure"
  | "governing_law"
  | "dispute_resolution_arbitration"
  | "notices"
  | "assignment"
  | "non_compete"
  | "non_solicitation"
  | "entire_agreement"
  | "severability"
  | "variation"
  | "waiver"
  | "counterparts"
  | "stamp_duty"
  | "taxes"
  | "insurance"
  | "anti_bribery"
  | "further_assurance"
  | "costs"
  | "relationship_of_parties"
  | "third_party_rights"
  | "board_meeting_heading"
  | "shareholder_meeting_heading"
  | "resolution_quorum"
  | "resolution_operative"
  | "resolution_certification"
  | "guarantee_parties"
  | "escrow_parties"
  | "novation_parties"

export type ContractTypeId =
  | "share_purchase_agreement"
  | "joint_venture_agreement"
  | "shareholders_agreement"
  | "asset_purchase_agreement"
  | "partnership_agreement"
  | "franchise_agreement"
  | "licensing_agreement"
  | "loan_agreement"
  | "guarantee_agreement"
  | "services_agreement"
  | "consultancy_agreement"
  | "employment_agreement"
  | "nda"
  | "memorandum_of_understanding"
  | "board_resolution"
  | "shareholder_resolution"
  | "supply_agreement"
  | "distribution_agreement"
  | "agency_agreement"
  | "escrow_agreement"
  | "pledge_agreement"
  | "hypothecation_agreement"
  | "lease_agreement_commercial"
  | "software_licence"
  | "data_processing_agreement"
  | "settlement_agreement"
  | "deed_of_novation"
  | "deed_of_assignment"
  | "side_letter"
  | "term_sheet"

export type ClauseType = {
  id: ClauseTypeId
  name: string
  description: string
  variables: readonly TemplateVariable[]
  /** Labelled synthetic sample. Never presented as sourced law. */
  syntheticBody: string
}

export type ContractType = {
  id: ContractTypeId
  name: string
  description: string
  defaultClauseTypeIds: readonly ClauseTypeId[]
}

const v = (name: string, required: boolean, description: string): TemplateVariable => ({ name, required, description })

const COMMON: readonly TemplateVariable[] = [
  v("partyA", true, "First party legal name"),
  v("partyB", true, "Second party legal name"),
  v("effectiveDate", true, "Effective date as recorded on the matter"),
  v("governingCity", true, "City named for notices / forum"),
]

function sample(paragraphs: string[]): string {
  return `${SYNTHETIC_SAMPLE_BANNER}\n\n${paragraphs.join("\n\n")}`
}

export const CLAUSE_TYPES: readonly ClauseType[] = [
  {
    id: "parties",
    name: "Parties",
    description: "Party identification block",
    variables: [...COMMON, v("partyAAddress", false, "Address of the first party"), v("partyBAddress", false, "Address of the second party")],
    syntheticBody: sample([
      "THIS AGREEMENT is made on {{effectiveDate}} BETWEEN:",
      "(1) {{partyA}}{{#if partyAAddress}}, of {{partyAAddress}}{{/if}} (the \"First Party\"); and",
      "(2) {{partyB}}{{#if partyBAddress}}, of {{partyBAddress}}{{/if}} (the \"Second Party\").",
      "The parties are together the \"Parties\" and each a \"Party\".",
    ]),
  },
  {
    id: "recitals",
    name: "Recitals",
    description: "Background recitals from matter facts only",
    variables: [...COMMON, v("recitalFacts", false, "Background facts taken from the matter")],
    syntheticBody: sample(["WHEREAS:", "{{recitalFacts}}", "NOW THEREFORE the Parties agree as follows."]),
  },
  {
    id: "definitions",
    name: "Definitions",
    description: "Defined terms",
    variables: [...COMMON, v("definedTerms", false, "Additional defined terms from the matter")],
    syntheticBody: sample([
      "In this Agreement, unless the context otherwise requires:",
      "\"Agreement\" means this instrument including its schedules.",
      "\"Business Day\" means a day other than Saturday, Sunday or a public holiday in {{governingCity}}.",
      "{{#if definedTerms}}{{definedTerms}}{{/if}}",
    ]),
  },
  {
    id: "interpretation",
    name: "Interpretation",
    description: "Construction rules",
    variables: COMMON,
    syntheticBody: sample([
      "Headings are for convenience only. A reference to a person includes that person's successors. Words in the singular include the plural.",
    ]),
  },
  {
    id: "consideration",
    name: "Consideration",
    description: "Consideration and subject-matter",
    variables: [...COMMON, v("consideration", false, "Consideration as recorded on the matter")],
    syntheticBody: sample([
      "In consideration of {{#if consideration}}{{consideration}}{{/if}}{{#unless consideration}}the consideration recorded on the matter{{/unless}} and of the mutual covenants in this Agreement, the Parties agree to the terms that follow.",
      "Whether this consideration satisfies the Contract Act 1872 [REQUIRES VERIFICATION] is a question for counsel on the facts.",
    ]),
  },
  {
    id: "payment",
    name: "Payment",
    description: "Price, timing and method",
    variables: [...COMMON, v("paymentAmount", false, "Amount"), v("paymentSchedule", false, "Schedule"), v("currency", false, "Currency")],
    syntheticBody: sample([
      "The Second Party shall pay {{#if currency}}{{currency}} {{/if}}{{#if paymentAmount}}{{paymentAmount}}{{/if}}{{#unless paymentAmount}}the amount recorded on the matter{{/unless}} to the First Party.",
      "{{#if paymentSchedule}}Payment shall be made in accordance with: {{paymentSchedule}}.{{/if}}{{#unless paymentSchedule}}Payment shall be made on {{effectiveDate}} unless the Parties record a different date in writing.{{/unless}}",
    ]),
  },
  {
    id: "term",
    name: "Term",
    description: "Duration",
    variables: [...COMMON, v("termLength", false, "Stated term")],
    syntheticBody: sample([
      "This Agreement shall continue{{#if termLength}} for {{termLength}}{{/if}} from {{effectiveDate}} unless terminated earlier in accordance with its terms.",
    ]),
  },
  {
    id: "commencement",
    name: "Commencement",
    description: "When obligations start",
    variables: COMMON,
    syntheticBody: sample(["This Agreement commences on {{effectiveDate}}."]),
  },
  {
    id: "termination",
    name: "Termination",
    description: "Exit and survival",
    variables: [...COMMON, v("terminationNoticeDays", false, "Notice period in days")],
    syntheticBody: sample([
      "Either Party may terminate this Agreement by written notice{{#if terminationNoticeDays}} of not less than {{terminationNoticeDays}} days{{/if}} if the other Party commits a material breach and fails to remedy it within a reasonable time after notice.",
      "Clauses that by their nature should survive termination (including confidentiality, indemnity, limitation of liability, governing law and dispute resolution) shall survive.",
    ]),
  },
  {
    id: "confidentiality",
    name: "Confidentiality",
    description: "Non-disclosure",
    variables: [...COMMON, v("confidentialityYears", false, "Survival in years")],
    syntheticBody: sample([
      "Each Party shall keep confidential the other Party's non-public information received in connection with this Agreement, except as required by law or with prior written consent.",
      "{{#if confidentialityYears}}This clause survives for {{confidentialityYears}} years after termination.{{/if}}",
    ]),
  },
  {
    id: "intellectual_property",
    name: "Intellectual property",
    description: "IP ownership and licence",
    variables: [...COMMON, v("ipOwner", false, "Party that owns foreground IP")],
    syntheticBody: sample([
      "Each Party retains its pre-existing intellectual property.",
      "{{#if ipOwner}}Foreground intellectual property created under this Agreement vests in {{ipOwner}} unless a schedule records otherwise.{{/if}}{{#unless ipOwner}}Foreground intellectual property created under this Agreement is to be recorded in a schedule before execution.{{/unless}}",
    ]),
  },
  {
    id: "data_protection",
    name: "Data protection",
    description: "Personal data handling",
    variables: [...COMMON, v("dataRole", false, "Controller/processor description from the matter")],
    syntheticBody: sample([
      "Each Party shall handle personal data only for the purpose of this Agreement and in accordance with applicable data-protection law of Pakistan [REQUIRES VERIFICATION], including any applicable provisions of the Personal Data Protection Bill / PDPA [REQUIRES VERIFICATION] or successor statute [REQUIRES VERIFICATION].",
      "{{#if dataRole}}For this engagement: {{dataRole}}.{{/if}}",
    ]),
  },
  {
    id: "indemnity",
    name: "Indemnity",
    description: "Indemnities",
    variables: [...COMMON, v("indemnityScope", false, "Scope recorded on the matter")],
    syntheticBody: sample([
      "Each Party shall indemnify the other against losses arising from that Party's breach of this Agreement or from its wilful misconduct, except to the extent caused by the indemnified Party.",
      "{{#if indemnityScope}}The indemnity is limited to: {{indemnityScope}}.{{/if}}",
    ]),
  },
  {
    id: "limitation_of_liability",
    name: "Limitation of liability",
    description: "Liability cap",
    variables: [...COMMON, v("liabilityCap", false, "Cap amount from the matter")],
    syntheticBody: sample([
      "Subject to mandatory law, neither Party's aggregate liability under this Agreement shall exceed {{#if liabilityCap}}{{liabilityCap}}{{/if}}{{#unless liabilityCap}}the amounts paid or payable under this Agreement in the twelve months before the claim{{/unless}}, excluding liability that cannot be limited (including fraud).",
    ]),
  },
  {
    id: "warranties",
    name: "Warranties",
    description: "Representations and warranties",
    variables: [...COMMON, v("warrantySet", false, "Warranty schedule reference")],
    syntheticBody: sample([
      "Each Party warrants that it has capacity and authority to enter into this Agreement.",
      "{{#if warrantySet}}The additional warranties in {{warrantySet}} form part of this Agreement.{{/if}}",
    ]),
  },
  {
    id: "conditions_precedent",
    name: "Conditions precedent",
    description: "CPs to completion",
    variables: [...COMMON, v("conditionsPrecedent", false, "CP list from the matter")],
    syntheticBody: sample([
      "{{#if conditionsPrecedent}}The obligations in the completion clause are conditional on: {{conditionsPrecedent}}.{{/if}}{{#unless conditionsPrecedent}}No conditions precedent are recorded in this synthetic sample. Record CPs from the matter before execution.{{/unless}}",
    ]),
  },
  {
    id: "force_majeure",
    name: "Force majeure",
    description: "Excuse for events beyond control",
    variables: COMMON,
    syntheticBody: sample([
      "A Party is not liable for delay or failure caused by an event beyond its reasonable control, provided it notifies the other Party promptly and resumes performance when reasonably able.",
    ]),
  },
  {
    id: "governing_law",
    name: "Governing law",
    description: "Choice of law",
    variables: COMMON,
    syntheticBody: sample([
      "This Agreement is governed by the laws of Pakistan [REQUIRES VERIFICATION], including the Contract Act 1872 [REQUIRES VERIFICATION] to the extent it applies to the facts.",
      "The courts at {{governingCity}} are named only if the dispute-resolution clause does not provide for arbitration.",
    ]),
  },
  {
    id: "dispute_resolution_arbitration",
    name: "Dispute resolution / arbitration",
    description: "Forum and seat",
    variables: [...COMMON, v("arbitrationSeat", false, "Seat of arbitration"), v("arbitratorCount", false, "Number of arbitrators")],
    syntheticBody: sample([
      "Any dispute arising out of this Agreement shall first be discussed in good faith for fifteen Business Days.",
      "If unresolved, the dispute shall be referred to arbitration in {{#if arbitrationSeat}}{{arbitrationSeat}}{{/if}}{{#unless arbitrationSeat}}{{governingCity}}{{/unless}} under the Arbitration Act 1940 [REQUIRES VERIFICATION] (or any successor statute that actually applies [REQUIRES VERIFICATION]), before {{#if arbitratorCount}}{{arbitratorCount}} arbitrator(s){{/if}}{{#unless arbitratorCount}}a sole arbitrator{{/unless}}.",
    ]),
  },
  {
    id: "notices",
    name: "Notices",
    description: "Service of notices",
    variables: [...COMMON, v("partyANoticeAddress", false, "Notice address A"), v("partyBNoticeAddress", false, "Notice address B")],
    syntheticBody: sample([
      "A notice under this Agreement shall be in writing and delivered by hand or reputable courier to the address last notified in writing.",
      "{{#if partyANoticeAddress}}First Party notices: {{partyANoticeAddress}}.{{/if}}",
      "{{#if partyBNoticeAddress}}Second Party notices: {{partyBNoticeAddress}}.{{/if}}",
    ]),
  },
  {
    id: "assignment",
    name: "Assignment",
    description: "No assignment without consent",
    variables: COMMON,
    syntheticBody: sample(["Neither Party may assign this Agreement without the prior written consent of the other Party, except to an affiliate that assumes the obligations in writing."]),
  },
  {
    id: "non_compete",
    name: "Non-compete",
    description: "Restraint (reasonableness is a legal question)",
    variables: [...COMMON, v("nonCompeteScope", false, "Scope, duration and territory from the matter")],
    syntheticBody: sample([
      "{{#if nonCompeteScope}}During the stated period, {{partyB}} shall not compete with {{partyA}} within: {{nonCompeteScope}}. Whether that restraint is enforceable under Pakistani law [REQUIRES VERIFICATION] (including any applicable Contract Act 1872 restraint-of-trade provisions [REQUIRES VERIFICATION]) is for counsel.{{/if}}{{#unless nonCompeteScope}}No non-compete is recorded. Do not invent duration, territory or scope.{{/unless}}",
    ]),
  },
  {
    id: "non_solicitation",
    name: "Non-solicitation",
    description: "Staff and customer non-solicit",
    variables: [...COMMON, v("nonSolicitMonths", false, "Duration in months")],
    syntheticBody: sample([
      "{{#if nonSolicitMonths}}For {{nonSolicitMonths}} months after termination, neither Party shall solicit the other Party's employees engaged on this matter, except by general advertisement.{{/if}}",
    ]),
  },
  {
    id: "entire_agreement",
    name: "Entire agreement",
    description: "Entire agreement",
    variables: COMMON,
    syntheticBody: sample(["This Agreement is the entire agreement between the Parties on its subject matter and supersedes prior negotiations, except for fraud."]),
  },
  {
    id: "severability",
    name: "Severability",
    description: "Severance of invalid terms",
    variables: COMMON,
    syntheticBody: sample(["If a provision is held invalid, the remaining provisions continue. The invalid provision shall be modified to the minimum extent needed to make it valid, if that can be done without changing the commercial bargain."]),
  },
  {
    id: "variation",
    name: "Variation",
    description: "Amendments in writing",
    variables: COMMON,
    syntheticBody: sample(["A variation of this Agreement is valid only if it is in writing and signed by the Parties."]),
  },
  {
    id: "waiver",
    name: "Waiver",
    description: "No implied waiver",
    variables: COMMON,
    syntheticBody: sample(["A failure to enforce a right is not a waiver of that right. A waiver is effective only if it is in writing."]),
  },
  {
    id: "counterparts",
    name: "Counterparts",
    description: "Execution in counterparts",
    variables: COMMON,
    syntheticBody: sample(["This Agreement may be executed in counterparts, each of which is an original, and together they form one instrument."]),
  },
  {
    id: "stamp_duty",
    name: "Stamp duty",
    description: "Stamp duty reminder — no computation",
    variables: [...COMMON, v("instrumentValue", false, "Value stated on the matter, not computed here")],
    syntheticBody: sample([
      "Stamp duty, if any, is payable according to the Stamp Act 1899 [REQUIRES VERIFICATION] and any provincial adaptation that actually applies to this instrument and place of execution [REQUIRES VERIFICATION]. This clause does not compute duty.",
      "{{#if instrumentValue}}The consideration stated for duty purposes on the matter is {{instrumentValue}}. Confirm the correct article and rate before stamping [REQUIRES VERIFICATION].{{/if}}",
      "MANUAL — do not compute court fee or stamp duty in this system.",
    ]),
  },
  {
    id: "taxes",
    name: "Taxes",
    description: "Tax gross-up reminder",
    variables: COMMON,
    syntheticBody: sample([
      "Each Party bears taxes imposed on it. Withholding, if required by the Income Tax Ordinance 2001 [REQUIRES VERIFICATION] or any other taxing statute that actually applies [REQUIRES VERIFICATION], shall be deducted and a certificate provided where the law requires it [REQUIRES VERIFICATION].",
    ]),
  },
  {
    id: "insurance",
    name: "Insurance",
    description: "Insurance covenants",
    variables: [...COMMON, v("insuranceRequirement", false, "Cover required by the matter")],
    syntheticBody: sample([
      "{{#if insuranceRequirement}}{{partyB}} shall maintain: {{insuranceRequirement}}, and produce evidence on request.{{/if}}{{#unless insuranceRequirement}}No insurance covenant is recorded.{{/unless}}",
    ]),
  },
  {
    id: "anti_bribery",
    name: "Anti-bribery",
    description: "Anti-corruption covenant",
    variables: COMMON,
    syntheticBody: sample([
      "Each Party shall comply with applicable anti-bribery law of Pakistan [REQUIRES VERIFICATION], including the Prevention of Corruption Act 1947 [REQUIRES VERIFICATION] and the National Accountability Ordinance 1999 [REQUIRES VERIFICATION] to the extent each actually applies to that Party.",
    ]),
  },
  {
    id: "further_assurance",
    name: "Further assurance",
    description: "Further acts",
    variables: COMMON,
    syntheticBody: sample(["Each Party shall execute documents and do acts reasonably required to give effect to this Agreement."]),
  },
  {
    id: "costs",
    name: "Costs",
    description: "Transaction costs",
    variables: COMMON,
    syntheticBody: sample(["Each Party bears its own costs of negotiating and executing this Agreement, unless a schedule records otherwise."]),
  },
  {
    id: "relationship_of_parties",
    name: "Relationship of the parties",
    description: "No partnership implied",
    variables: COMMON,
    syntheticBody: sample(["Nothing in this Agreement creates a partnership, joint venture or employment, or authorises a Party to bind the other, except as expressly stated."]),
  },
  {
    id: "third_party_rights",
    name: "Third party rights",
    description: "No third-party enforcement",
    variables: COMMON,
    syntheticBody: sample([
      "A person who is not a Party has no right to enforce this Agreement. Whether any exception arises under the Contract Act 1872 [REQUIRES VERIFICATION] is for counsel on the facts.",
    ]),
  },
  {
    id: "board_meeting_heading",
    name: "Board meeting heading",
    description: "Company, meeting type, date and place for a board resolution",
    variables: [...COMMON, v("meetingType", false, "Meeting type recorded on the matter"), v("meetingPlace", false, "Place of meeting")],
    syntheticBody: sample([
      "{{partyA}}",
      "{{#if meetingType}}{{meetingType}}{{/if}}{{#unless meetingType}}Meeting of the Board of Directors{{/unless}}",
      "Held on {{effectiveDate}} at {{#if meetingPlace}}{{meetingPlace}}{{/if}}{{#unless meetingPlace}}{{governingCity}}{{/unless}}.",
      "This is a synthetic style sample of a company resolution. It is not an agreement.",
    ]),
  },
  {
    id: "shareholder_meeting_heading",
    name: "Shareholder meeting heading",
    description: "Company, meeting type, date and place for a shareholder resolution",
    variables: [...COMMON, v("meetingType", false, "Meeting type recorded on the matter"), v("meetingPlace", false, "Place of meeting")],
    syntheticBody: sample([
      "{{partyA}}",
      "{{#if meetingType}}{{meetingType}}{{/if}}{{#unless meetingType}}General meeting of the members{{/unless}}",
      "Held on {{effectiveDate}} at {{#if meetingPlace}}{{meetingPlace}}{{/if}}{{#unless meetingPlace}}{{governingCity}}{{/unless}}.",
      "This is a synthetic style sample of a company resolution. It is not an agreement.",
    ]),
  },
  {
    id: "resolution_quorum",
    name: "Quorum and attendance",
    description: "Quorum and persons present (directors or members)",
    variables: [...COMMON, v("attendees", false, "Directors or members present, from the matter")],
    syntheticBody: sample([
      "The following directors or members were present and, as recorded on the matter, constituted a quorum:",
      "{{#if attendees}}{{attendees}}{{/if}}{{#unless attendees}}the directors or members recorded on the matter{{/unless}}.",
      "Whether that attendance meets the quorum required by the Companies Act 2017 [REQUIRES VERIFICATION], or by the company's articles, is for counsel. No section is stated.",
    ]),
  },
  {
    id: "resolution_operative",
    name: "Operative resolutions",
    description: "RESOLVED THAT ... operative text from the matter",
    variables: [...COMMON, v("operativeResolutions", false, "Operative resolution text from the matter")],
    syntheticBody: sample([
      "RESOLVED THAT:",
      "{{#if operativeResolutions}}{{operativeResolutions}}{{/if}}{{#unless operativeResolutions}}the decision recorded on the matter is adopted in the terms recorded there.{{/unless}}",
    ]),
  },
  {
    id: "resolution_certification",
    name: "Certification",
    description: "Certification by the chair, a director or the company secretary",
    variables: [
      ...COMMON,
      v("certifierName", false, "Name of the certifying officer"),
      v("certifierOffice", false, "Chair, director or company secretary"),
    ],
    syntheticBody: sample([
      "Certified as a true copy of the resolution passed at the meeting recorded above.",
      "_____________________________",
      "{{#if certifierOffice}}{{certifierOffice}}{{/if}}{{#unless certifierOffice}}Chair / Director / Company Secretary{{/unless}}",
      "Name: {{#if certifierName}}{{certifierName}}{{/if}}{{#unless certifierName}}as recorded on the matter{{/unless}}",
      "Whether any filing or form under the Companies Act 2017 [REQUIRES VERIFICATION] is required is for counsel. No section is stated.",
    ]),
  },
  {
    id: "guarantee_parties",
    name: "Guarantee parties",
    description: "Guarantor, creditor and principal debtor",
    variables: [
      ...COMMON,
      v("guarantor", false, "Guarantor legal name"),
      v("creditor", false, "Creditor legal name"),
      v("principalDebtor", false, "Principal debtor legal name"),
    ],
    syntheticBody: sample([
      "THIS GUARANTEE is made on {{effectiveDate}} BETWEEN:",
      "(1) {{#if guarantor}}{{guarantor}}{{/if}}{{#unless guarantor}}{{partyA}}{{/unless}} (the \"Guarantor\");",
      "(2) {{#if creditor}}{{creditor}}{{/if}}{{#unless creditor}}{{partyB}}{{/unless}} (the \"Creditor\"); and",
      "(3) {{#if principalDebtor}}{{principalDebtor}}{{/if}}{{#unless principalDebtor}}the principal debtor recorded on the matter{{/unless}} (the \"Principal Debtor\").",
    ]),
  },
  {
    id: "escrow_parties",
    name: "Escrow parties",
    description: "Escrow agent and the two parties",
    variables: [...COMMON, v("escrowAgent", false, "Escrow agent legal name")],
    syntheticBody: sample([
      "THIS ESCROW AGREEMENT is made on {{effectiveDate}} BETWEEN:",
      "(1) {{partyA}} (the \"First Party\");",
      "(2) {{partyB}} (the \"Second Party\"); and",
      "(3) {{#if escrowAgent}}{{escrowAgent}}{{/if}}{{#unless escrowAgent}}the escrow agent recorded on the matter{{/unless}} (the \"Escrow Agent\").",
    ]),
  },
  {
    id: "novation_parties",
    name: "Novation parties",
    description: "Outgoing, incoming and continuing parties",
    variables: [
      ...COMMON,
      v("outgoingParty", false, "Outgoing party legal name"),
      v("incomingParty", false, "Incoming party legal name"),
      v("continuingParty", false, "Continuing party legal name"),
    ],
    syntheticBody: sample([
      "THIS DEED OF NOVATION is made on {{effectiveDate}} BETWEEN:",
      "(1) {{#if outgoingParty}}{{outgoingParty}}{{/if}}{{#unless outgoingParty}}{{partyA}}{{/unless}} (the \"Outgoing Party\");",
      "(2) {{#if incomingParty}}{{incomingParty}}{{/if}}{{#unless incomingParty}}{{partyB}}{{/unless}} (the \"Incoming Party\"); and",
      "(3) {{#if continuingParty}}{{continuingParty}}{{/if}}{{#unless continuingParty}}the continuing party recorded on the matter{{/unless}} (the \"Continuing Party\").",
    ]),
  },
]

const CORE_CLOSE: readonly ClauseTypeId[] = [
  "governing_law",
  "dispute_resolution_arbitration",
  "notices",
  "assignment",
  "entire_agreement",
  "severability",
  "variation",
  "waiver",
  "counterparts",
  "stamp_duty",
]

const CORE_OPEN: readonly ClauseTypeId[] = ["parties", "recitals", "definitions", "interpretation"]

export const CONTRACT_TYPES: readonly ContractType[] = [
  {
    id: "share_purchase_agreement",
    name: "Share purchase agreement",
    description: "SPA skeleton from the clause library",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "conditions_precedent",
      "warranties",
      "indemnity",
      "limitation_of_liability",
      "confidentiality",
      "termination",
      "taxes",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "joint_venture_agreement",
    name: "Joint venture agreement",
    description: "JV skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "term",
      "intellectual_property",
      "confidentiality",
      "non_compete",
      "non_solicitation",
      "termination",
      "indemnity",
      "limitation_of_liability",
      "relationship_of_parties",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "shareholders_agreement",
    name: "Shareholders' agreement",
    description: "SHA skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "term",
      "confidentiality",
      "non_compete",
      "termination",
      "assignment",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "asset_purchase_agreement",
    name: "Asset purchase agreement",
    description: "APA skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "conditions_precedent",
      "warranties",
      "indemnity",
      "taxes",
      "stamp_duty",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "partnership_agreement",
    name: "Partnership agreement",
    description: "Partnership skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "term",
      "payment",
      "confidentiality",
      "non_compete",
      "termination",
      "relationship_of_parties",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "franchise_agreement",
    name: "Franchise agreement",
    description: "Franchise skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "intellectual_property",
      "confidentiality",
      "non_compete",
      "termination",
      "insurance",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "licensing_agreement",
    name: "Licensing agreement",
    description: "Licence skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "intellectual_property",
      "confidentiality",
      "limitation_of_liability",
      "termination",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "loan_agreement",
    name: "Loan agreement",
    description: "Loan skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "warranties",
      "termination",
      "notices",
      "stamp_duty",
      "taxes",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "guarantee_agreement",
    name: "Guarantee",
    description: "Guarantee skeleton",
    defaultClauseTypeIds: ["guarantee_parties", "recitals", "definitions", "interpretation", "consideration", "indemnity", "limitation_of_liability", "notices", ...CORE_CLOSE],
  },
  {
    id: "services_agreement",
    name: "Services agreement",
    description: "Services skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "intellectual_property",
      "confidentiality",
      "data_protection",
      "limitation_of_liability",
      "termination",
      "anti_bribery",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "consultancy_agreement",
    name: "Consultancy agreement",
    description: "Consultancy skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "intellectual_property",
      "confidentiality",
      "non_solicitation",
      "relationship_of_parties",
      "termination",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "employment_agreement",
    name: "Employment agreement",
    description: "Employment skeleton — labour statute points unverified",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "commencement",
      "payment",
      "confidentiality",
      "intellectual_property",
      "non_compete",
      "non_solicitation",
      "termination",
      "data_protection",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "nda",
    name: "Non-disclosure agreement",
    description: "NDA skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "confidentiality", "term", "intellectual_property", "limitation_of_liability", ...CORE_CLOSE],
  },
  {
    id: "memorandum_of_understanding",
    name: "Memorandum of understanding",
    description: "MoU skeleton — binding intent must be recorded on the matter",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "term", "confidentiality", "governing_law", "notices", "entire_agreement", "stamp_duty"],
  },
  {
    id: "board_resolution",
    name: "Board resolution",
    description: "Board resolution skeleton — Companies Act 2017 points unverified; no section is stated",
    defaultClauseTypeIds: ["board_meeting_heading", "resolution_quorum", "resolution_operative", "resolution_certification"],
  },
  {
    id: "shareholder_resolution",
    name: "Shareholder resolution",
    description: "Shareholder resolution skeleton — Companies Act 2017 points unverified; no section is stated",
    defaultClauseTypeIds: ["shareholder_meeting_heading", "resolution_quorum", "resolution_operative", "resolution_certification"],
  },
  {
    id: "supply_agreement",
    name: "Supply agreement",
    description: "Supply skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "warranties",
      "limitation_of_liability",
      "termination",
      "force_majeure",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "distribution_agreement",
    name: "Distribution agreement",
    description: "Distribution skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "non_compete",
      "intellectual_property",
      "termination",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "agency_agreement",
    name: "Agency agreement",
    description: "Agency skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "payment", "term", "relationship_of_parties", "termination", ...CORE_CLOSE],
  },
  {
    id: "escrow_agreement",
    name: "Escrow agreement",
    description: "Escrow skeleton",
    defaultClauseTypeIds: ["escrow_parties", "recitals", "definitions", "interpretation", "consideration", "payment", "term", "notices", ...CORE_CLOSE],
  },
  {
    id: "pledge_agreement",
    name: "Pledge agreement",
    description: "Pledge skeleton — Companies Act / Contract Act points unverified",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "warranties", "further_assurance", "stamp_duty", ...CORE_CLOSE],
  },
  {
    id: "hypothecation_agreement",
    name: "Hypothecation agreement",
    description: "Hypothecation skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "payment", "warranties", "stamp_duty", ...CORE_CLOSE],
  },
  {
    id: "lease_agreement_commercial",
    name: "Commercial lease",
    description: "Lease skeleton — stamp and rent-control points unverified",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "payment", "term", "insurance", "termination", "stamp_duty", ...CORE_CLOSE],
  },
  {
    id: "software_licence",
    name: "Software licence",
    description: "Software licence skeleton",
    defaultClauseTypeIds: [
      ...CORE_OPEN,
      "consideration",
      "payment",
      "term",
      "intellectual_property",
      "confidentiality",
      "data_protection",
      "limitation_of_liability",
      "termination",
      ...CORE_CLOSE,
    ],
  },
  {
    id: "data_processing_agreement",
    name: "Data processing agreement",
    description: "DPA skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "data_protection", "confidentiality", "term", "limitation_of_liability", ...CORE_CLOSE],
  },
  {
    id: "settlement_agreement",
    name: "Settlement agreement",
    description: "Settlement skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "payment", "confidentiality", "governing_law", "dispute_resolution_arbitration", "entire_agreement", "stamp_duty"],
  },
  {
    id: "deed_of_novation",
    name: "Deed of novation",
    description: "Novation skeleton",
    defaultClauseTypeIds: ["novation_parties", "recitals", "definitions", "interpretation", "consideration", "assignment", "further_assurance", ...CORE_CLOSE],
  },
  {
    id: "deed_of_assignment",
    name: "Deed of assignment",
    description: "Assignment deed skeleton",
    defaultClauseTypeIds: [...CORE_OPEN, "consideration", "assignment", "warranties", "further_assurance", "stamp_duty", ...CORE_CLOSE],
  },
  {
    id: "side_letter",
    name: "Side letter",
    description: "Side letter skeleton",
    defaultClauseTypeIds: ["parties", "recitals", "consideration", "confidentiality", "governing_law", "entire_agreement"],
  },
  {
    id: "term_sheet",
    name: "Term sheet",
    description: "Term sheet skeleton — binding intent from the matter only",
    defaultClauseTypeIds: ["parties", "recitals", "consideration", "payment", "term", "confidentiality", "governing_law"],
  },
]

const CLAUSE_BY_ID = new Map(CLAUSE_TYPES.map((c) => [c.id, c]))
const CONTRACT_BY_ID = new Map(CONTRACT_TYPES.map((c) => [c.id, c]))

export function getClauseType(id: string): ClauseType | null {
  return CLAUSE_BY_ID.get(id as ClauseTypeId) ?? null
}

export function getContractType(id: string): ContractType | null {
  return CONTRACT_BY_ID.get(id as ContractTypeId) ?? null
}

export function isClauseTypeId(id: string): id is ClauseTypeId {
  return CLAUSE_BY_ID.has(id as ClauseTypeId)
}

export function isContractTypeId(id: string): id is ContractTypeId {
  return CONTRACT_BY_ID.has(id as ContractTypeId)
}
