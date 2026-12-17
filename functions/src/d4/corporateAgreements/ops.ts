/**
 * L12.1 Corporate Agreements Engine and L13.3 Brief-to-Agreement HTTP operations.
 *
 * Extends Module 25 (contracts collection, clause library) and Module 30
 * (templates engine, DOCX/PDF export). Does not replace either.
 * Permission reuses D4 draft actions on the matter.
 */

import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { DraftCharsetError, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"
import { adminDb } from "../../admin"
import { isContentionAbort } from "../../d1/contention"
import { decodeCursor, encodeCursor, parsePage, type Page } from "../../d1/pagination"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { requireMatterAction, requireStillPermitted } from "../drafts"
import {
  MAX_CONTRACT_BODY_BYTES,
  exportContractOp,
  sha256Hex,
  type ContractClauseSlot,
  type ContractRead,
} from "../contractMaker/ops"
import { isClauseTypeId, type ClauseTypeId } from "../contractMaker/clauseLibrary"
import { assembleFromBriefInput, joinAgreement, renderSchedules } from "./assemble"
import {
  AGREEMENT_TYPES,
  isAgreementTypeId,
  isScheduleId,
  getAgreementType,
  gapPlaceholder,
  type AgreementGap,
  type AgreementTypeId,
  type ScheduleId,
} from "./catalogue"
import { detectGaps, type BriefInput } from "./gaps"

const briefs = () => adminDb().collection("agreement_briefs")
const contracts = () => adminDb().collection("contracts")
const versions = () => adminDb().collection("contract_versions")
const matters = () => adminDb().collection("matters")

const FREE_TEXT_FLOOR: Classification = "internal"
const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

export type AgreementTypeSummary = {
  id: AgreementTypeId
  name: string
  description: string
  contractTypeId: string
  requiredClauseTypeIds: ClauseTypeId[]
  optionalClauseTypeIds: ClauseTypeId[]
  requiredFields: string[]
  optionalFields: string[]
  defaultScheduleIds: ScheduleId[]
  optionalScheduleIds: ScheduleId[]
}

export type BriefView = {
  briefId: string
  matterId: string
  agreementTypeId: AgreementTypeId
  title: string
  classification: string
  contractId: string | null
  createdBy: string
  createdAt: string | null
  updatedAt: string | null
}

export type BriefRead = BriefView & {
  fields: BriefInput
  gaps: AgreementGap[]
  includeOptionalClauseTypeIds: ClauseTypeId[]
  includeScheduleIds: ScheduleId[]
}

export type AssembledAgreementRead = ContractRead & {
  briefId: string
  agreementTypeId: AgreementTypeId
  gaps: AgreementGap[]
  schedules: Array<{ id: ScheduleId; heading: string; body: string }>
  engine: "l12_1"
}

function withinClearance(raw: unknown, clearance: Classification): boolean {
  return isKnownClassification(raw) && rankOf(raw) <= rankOf(clearance)
}

function strictest(labels: Classification[]): Classification {
  return labels.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a))
}

function classifyForMatter(
  caller: Caller,
  matter: DocumentData,
  requested: Classification | undefined,
  extras: readonly Classification[] = []
): Classification {
  const label: unknown = matter.classification
  if (!isKnownClassification(label)) throw new HttpError(403, "clearance")
  if (matter.status === "closed") throw new HttpError(409, "matter_closed")
  if (requested !== undefined && rankOf(requested) < rankOf(label)) throw new HttpError(422, "classification_below_matter")
  const result = strictest([label, FREE_TEXT_FLOOR, ...(requested === undefined ? [] : [requested]), ...extras])
  if (rankOf(caller.clearanceLevel) < rankOf(result)) throw new HttpError(403, "clearance")
  return result
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string") throw bad("invalid_title")
  try {
    const title = requireSupportedDraftTitle(value.trim()).trim()
    if (title === "") throw bad("invalid_title")
    return title
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function parseOptionalString(value: unknown, code: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw bad(code)
  const trimmed = value.trim()
  if (trimmed.length > 8000) throw bad(code)
  return trimmed === "" ? undefined : trimmed
}

function parseClauseIds(raw: unknown): ClauseTypeId[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > 80) throw bad("invalid_clause_type")
  const out: ClauseTypeId[] = []
  for (const id of raw) {
    if (typeof id !== "string" || !isClauseTypeId(id)) throw bad("invalid_clause_type")
    if (!out.includes(id)) out.push(id)
  }
  return out
}

function parseScheduleIds(raw: unknown): ScheduleId[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > 20) throw bad("invalid_schedule")
  const out: ScheduleId[] = []
  for (const id of raw) {
    if (typeof id !== "string" || !isScheduleId(id)) throw bad("invalid_schedule")
    if (!out.includes(id)) out.push(id)
  }
  return out
}

function parseBriefFields(data: Data, agreementTypeId: AgreementTypeId): BriefInput {
  return {
    agreementTypeId,
    title: parseOptionalString(data.title, "invalid_title"),
    partyA: parseOptionalString(data.partyA, "invalid_variables"),
    partyB: parseOptionalString(data.partyB, "invalid_variables"),
    partyAAddress: parseOptionalString(data.partyAAddress, "invalid_variables"),
    partyBAddress: parseOptionalString(data.partyBAddress, "invalid_variables"),
    effectiveDate: parseOptionalString(data.effectiveDate, "invalid_variables"),
    governingCity: parseOptionalString(data.governingCity, "invalid_variables"),
    governingLaw: parseOptionalString(data.governingLaw, "invalid_variables"),
    disputeForum: parseOptionalString(data.disputeForum, "invalid_variables"),
    consideration: parseOptionalString(data.consideration, "invalid_variables"),
    keyTerms: parseOptionalString(data.keyTerms, "invalid_variables"),
    recitalFacts: parseOptionalString(data.recitalFacts, "invalid_variables"),
    paymentAmount: parseOptionalString(data.paymentAmount, "invalid_variables"),
    currency: parseOptionalString(data.currency, "invalid_variables"),
    termLength: parseOptionalString(data.termLength, "invalid_variables"),
    warrantySet: parseOptionalString(data.warrantySet, "invalid_variables"),
    conditionsPrecedent: parseOptionalString(data.conditionsPrecedent, "invalid_variables"),
    includeOptionalClauseTypeIds: parseClauseIds(data.includeOptionalClauseTypeIds),
    includeScheduleIds: parseScheduleIds(data.includeScheduleIds),
  }
}

/** Firestore rejects `undefined` in document fields. */
function persistableFields(fields: BriefInput): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

function briefView(id: string, d: DocumentData): BriefView {
  return {
    briefId: id,
    matterId: d.matterId,
    agreementTypeId: d.agreementTypeId,
    title: d.title,
    classification: d.classification,
    contractId: typeof d.contractId === "string" ? d.contractId : null,
    createdBy: d.createdBy,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  }
}

function briefRead(id: string, d: DocumentData): BriefRead {
  const fields = (d.fields ?? {}) as BriefInput
  return {
    ...briefView(id, d),
    fields: { ...fields, agreementTypeId: d.agreementTypeId },
    gaps: Array.isArray(d.gaps) ? (d.gaps as AgreementGap[]) : detectGaps({ ...fields, agreementTypeId: d.agreementTypeId }),
    includeOptionalClauseTypeIds: Array.isArray(d.includeOptionalClauseTypeIds) ? d.includeOptionalClauseTypeIds : [],
    includeScheduleIds: Array.isArray(d.includeScheduleIds) ? d.includeScheduleIds : [],
  }
}

function parseRequestedClassification(value: unknown): Classification {
  if (typeof value !== "string" || !isKnownClassification(value)) throw bad("invalid_classification")
  return value
}

function parseTimeCursor(cursor: string, matterId: string): { updatedAt: Timestamp; id: string } {
  const { sortKey, id } = decodeCursor(cursor)
  const parts = /^([A-Za-z0-9_-]{1,128})\.(\d{1,12})\.(\d{1,9})$/.exec(sortKey)
  if (!parts || !isSafeDocId(id) || parts[1] !== matterId) throw bad("invalid_cursor")
  const [seconds, nanos] = [Number(parts[2]), Number(parts[3])]
  try {
    return { updatedAt: new Timestamp(seconds, nanos), id }
  } catch {
    throw bad("invalid_cursor")
  }
}

async function loadBriefForCaller(
  caller: Caller,
  briefId: string,
  action: "draft.read" | "draft.create"
): Promise<{ id: string; data: DocumentData }> {
  if (!isSafeDocId(briefId)) throw notFound()
  const snap = await briefs().doc(briefId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || typeof data.matterId !== "string") throw notFound()
  await requireMatterAction(caller, action, data.matterId)
  if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  return { id: snap.id, data }
}

function guardAssembledBody(text: string): string {
  // Charset is applied per clause/schedule (Module 25). The joined instrument keeps
  // assembleContract's synthetic banner, including its Pd dash.
  if (Buffer.byteLength(text, "utf8") > MAX_CONTRACT_BODY_BYTES) throw new HttpError(422, "draft_too_large")
  return text
}

async function wrapCharset<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function labelsOf(slots: readonly ContractClauseSlot[]): Classification[] {
  return slots.flatMap((s) => (s.sourceClassification ? [s.sourceClassification] : []))
}

export const listAgreementTypesOp: FirmOperation<{ agreementTypes: AgreementTypeSummary[] }> = {
  auth: "firm",
  kind: "general",
  action: "doctype.read",
  target: "document_types",
  run: async ({ caller }, _data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    await requirePermission(caller, "doctype.read")
    await audit.allow()
    return {
      agreementTypes: AGREEMENT_TYPES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        contractTypeId: t.contractTypeId,
        requiredClauseTypeIds: [...t.requiredClauseTypeIds],
        optionalClauseTypeIds: [...t.optionalClauseTypeIds],
        requiredFields: [...t.requiredFields],
        optionalFields: [...t.optionalFields],
        defaultScheduleIds: [...t.defaultScheduleIds],
        optionalScheduleIds: [...t.optionalScheduleIds],
      })),
    }
  },
}

export const captureBriefOp: FirmOperation<BriefRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.create",
  target: "agreement_briefs",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    if (typeof data.agreementTypeId !== "string" || !isAgreementTypeId(data.agreementTypeId)) throw bad("invalid_agreement_type")
    const type = getAgreementType(data.agreementTypeId)!
    const fields = parseBriefFields(data, type.id)
    const title = fields.title ? parseTitle(fields.title) : `${type.name} brief`
    const gaps = detectGaps(fields)
    const requested = data.classification === undefined ? undefined : parseRequestedClassification(data.classification)
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.create", matterId)
    const matter = (await matters().doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    classifyForMatter(caller, matter, requested)
    const ref = briefs().doc()
    const briefId = ref.id
    audit.target = `agreement_briefs/${briefId}`
    const read = await adminDb().runTransaction(async (tx) => {
      const stamp = Timestamp.now()
      const current = await requireStillPermitted(tx, caller, "draft.create", matterId)
      const classification = classifyForMatter(caller, current, requested)
      await audit.stage(tx, "allow", "ok")
      const row = {
        firmId: caller.firmId,
        matterId,
        agreementTypeId: type.id,
        title,
        classification,
        fields: persistableFields(fields),
        gaps,
        includeOptionalClauseTypeIds: fields.includeOptionalClauseTypeIds ?? [],
        includeScheduleIds: fields.includeScheduleIds ?? [...type.defaultScheduleIds],
        contractId: null,
        createdBy: caller.uid,
        createdAt: stamp,
        updatedAt: stamp,
      }
      tx.create(ref, row)
      return briefRead(briefId, row)
    })
    audit.committed()
    return read
  },
}

export const getBriefOp: FirmOperation<BriefRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "agreement_briefs",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const briefId = typeof data.briefId === "string" ? data.briefId : ""
    const loaded = await loadBriefForCaller(caller, briefId, "draft.read")
    audit.target = `agreement_briefs/${briefId}`
    await audit.allow()
    return briefRead(loaded.id, loaded.data)
  },
}

export const listBriefsOp: FirmOperation<Page<BriefView>> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "agreement_briefs",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    const { limit, cursor } = parsePage(data)
    const after = cursor === null ? null : parseTimeCursor(cursor, matterId)
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.read", matterId)
    // firmId + matterId equality only — no orderBy, so no new composite index. Sort and page in memory.
    const snap = await briefs().where("firmId", "==", caller.firmId).where("matterId", "==", matterId).get()
    const ranked = snap.docs
      .map((doc) => ({ id: doc.id, row: doc.data() }))
      .filter((item) => withinClearance(item.row.classification, caller.clearanceLevel))
      .sort((a, b) => {
        const at = a.row.updatedAt as Timestamp | undefined
        const bt = b.row.updatedAt as Timestamp | undefined
        const as = at ? at.seconds * 1e9 + at.nanoseconds : 0
        const bs = bt ? bt.seconds * 1e9 + bt.nanoseconds : 0
        return bs - as || (a.id < b.id ? 1 : -1)
      })
    const afterIndex = after ? ranked.findIndex((item) => item.id === after.id) : -1
    if (after && afterIndex < 0) throw bad("invalid_cursor")
    const start = after ? afterIndex + 1 : 0
    const window = ranked.slice(start, start + limit)
    const more = start + limit < ranked.length
    await audit.allow()
    const last = window[window.length - 1]
    const lastStamp = last?.row.updatedAt as Timestamp | undefined
    return {
      items: window.map(({ id, row }) => briefView(id, row)),
      nextCursor: more && last && lastStamp ? encodeCursor(`${matterId}.${lastStamp.seconds}.${lastStamp.nanoseconds}`, last.id) : null,
    }
  },
}

function assembledRead(
  contractId: string,
  briefId: string,
  agreementTypeId: AgreementTypeId,
  row: DocumentData,
  assembledBody: string,
  slots: ContractClauseSlot[],
  variables: Record<string, string>,
  gaps: AgreementGap[],
  schedules: Array<{ id: ScheduleId; heading: string; body: string }>
): AssembledAgreementRead {
  return {
    contractId,
    matterId: row.matterId,
    contractTypeId: row.contractTypeId,
    title: row.title,
    classification: row.classification,
    currentVersion: row.currentVersion,
    currentBodySha256: row.currentBodySha256,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    assembledBody,
    clauses: slots,
    variables,
    briefId,
    agreementTypeId,
    gaps,
    schedules,
    engine: "l12_1",
  }
}

export const assembleFromBriefOp: FirmOperation<AssembledAgreementRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.create",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    let briefId = typeof data.briefId === "string" && data.briefId !== "" ? data.briefId : null
    let fields: BriefInput
    let typeId: AgreementTypeId
    let storedBriefClassification: Classification | undefined
    if (briefId) {
      const loaded = await loadBriefForCaller(caller, briefId, "draft.create")
      if (loaded.data.matterId !== matterId) throw notFound()
      typeId = loaded.data.agreementTypeId
      if (!isAgreementTypeId(typeId)) throw bad("invalid_agreement_type")
      if (isKnownClassification(loaded.data.classification)) storedBriefClassification = loaded.data.classification
      const stored = (loaded.data.fields ?? {}) as BriefInput
      const overlay = parseBriefFields(data, typeId)
      fields = {
        ...stored,
        ...Object.fromEntries(Object.entries(overlay).filter(([, v]) => v !== undefined)),
        agreementTypeId: typeId,
      }
    } else {
      if (typeof data.agreementTypeId !== "string" || !isAgreementTypeId(data.agreementTypeId)) throw bad("invalid_agreement_type")
      typeId = data.agreementTypeId
      fields = parseBriefFields(data, typeId)
    }
    const type = getAgreementType(typeId)!
    const requested = data.classification === undefined ? undefined : parseRequestedClassification(data.classification)
    const briefFloor: Classification[] = storedBriefClassification ? [storedBriefClassification] : []
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.create", matterId)
    const matter = (await matters().doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    classifyForMatter(caller, matter, requested, briefFloor)
    const accessCeiling = strictest([
      isKnownClassification(matter.classification) ? matter.classification : FREE_TEXT_FLOOR,
      ...briefFloor,
      ...(requested === undefined ? [] : [requested]),
    ])
    const assembled = await wrapCharset(() => assembleFromBriefInput(caller, type, fields, accessCeiling))
    const assembledBody = guardAssembledBody(assembled.assembledBody)
    const bodySha256 = sha256Hex(assembledBody)
    const contractRef = contracts().doc()
    const contractId = contractRef.id
    const briefRef = briefId ? briefs().doc(briefId) : briefs().doc()
    briefId = briefRef.id
    audit.target = `contracts/${contractId}`
    const read = await adminDb().runTransaction(async (tx) => {
      const stamp = Timestamp.now()
      const current = await requireStillPermitted(tx, caller, "draft.create", matterId)
      const briefSnap = await tx.get(briefRef)
      const liveBrief = briefSnap.data()
      const liveBriefLabel =
        liveBrief && isKnownClassification(liveBrief.classification) ? liveBrief.classification : storedBriefClassification
      const classification = classifyForMatter(caller, current, requested, [
        ...labelsOf(assembled.slots),
        ...(liveBriefLabel ? [liveBriefLabel] : []),
      ])
      await audit.stage(tx, "allow", "ok")
      const title = assembled.title
      const row = {
        firmId: caller.firmId,
        matterId,
        contractTypeId: type.contractTypeId,
        title,
        classification,
        currentVersion: 1,
        currentBodySha256: bodySha256,
        assembledBody,
        clauses: assembled.slots,
        variables: assembled.variables,
        engine: "l12_1",
        agreementTypeId: type.id,
        briefId,
        gaps: assembled.gaps,
        schedules: assembled.schedules,
        createdBy: caller.uid,
        createdAt: stamp,
        updatedAt: stamp,
      }
      tx.create(contractRef, row)
      tx.create(versions().doc(`${contractId}_1`), {
        firmId: caller.firmId,
        matterId,
        contractId,
        version: 1,
        title,
        assembledBody,
        bodySha256,
        clauses: assembled.slots,
        classification,
        createdBy: caller.uid,
        createdAt: stamp,
      })
      const briefRow = {
        firmId: caller.firmId,
        matterId,
        agreementTypeId: type.id,
        title,
        classification,
        fields: persistableFields(fields),
        gaps: assembled.gaps,
        includeOptionalClauseTypeIds: fields.includeOptionalClauseTypeIds ?? [],
        includeScheduleIds: assembled.scheduleIds,
        contractId,
        createdBy: caller.uid,
        createdAt: stamp,
        updatedAt: stamp,
      }
      if (briefSnap.exists) {
        const existing = briefSnap.data()
        if (!existing || existing.firmId !== caller.firmId) throw notFound()
        tx.update(briefRef, {
          fields: persistableFields(fields),
          gaps: assembled.gaps,
          includeOptionalClauseTypeIds: briefRow.includeOptionalClauseTypeIds,
          includeScheduleIds: assembled.scheduleIds,
          contractId,
          title,
          classification,
          updatedAt: stamp,
        })
      } else {
        tx.create(briefRef, briefRow)
      }
      return assembledRead(contractId, briefId!, type.id, row, assembledBody, assembled.slots, assembled.variables, assembled.gaps, assembled.schedules)
    })
    audit.committed()
    return read
  },
}

export const configureSchedulesAndWarrantiesOp: FirmOperation<AssembledAgreementRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.edit",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const contractId = typeof data.contractId === "string" ? data.contractId : ""
    const baseVersion = data.baseVersion
    if (typeof baseVersion !== "number" || !Number.isSafeInteger(baseVersion) || baseVersion < 1) throw bad("invalid_version")
    if (!isSafeDocId(contractId)) throw notFound()
    audit.target = `contracts/${contractId}`
    const snap = await contracts().doc(contractId).get()
    const current = snap.data()
    if (!current || current.firmId !== caller.firmId || typeof current.matterId !== "string") throw notFound()
    await requireMatterAction(caller, "draft.edit", current.matterId)
    const matter = (await matters().doc(current.matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    classifyForMatter(caller, matter, undefined)
    if (!withinClearance(current.classification, caller.clearanceLevel)) throw notFound()
    if (current.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
    const agreementTypeId = current.agreementTypeId
    if (typeof agreementTypeId !== "string" || !isAgreementTypeId(agreementTypeId)) throw bad("invalid_agreement_type")
    const type = getAgreementType(agreementTypeId)!
    const scheduleIds = parseScheduleIds(data.includeScheduleIds) ?? []
    const allowed = new Set([...type.defaultScheduleIds, ...type.optionalScheduleIds])
    for (const id of scheduleIds) {
      if (!allowed.has(id)) throw bad("invalid_schedule")
    }
    const warrantySet = parseOptionalString(data.warrantySet, "invalid_variables")
    const conditionsPrecedent = parseOptionalString(data.conditionsPrecedent, "invalid_variables")
    const variables = { ...((current.variables as Record<string, string>) ?? {}) }
    if (warrantySet !== undefined) variables.warrantySet = warrantySet
    if (conditionsPrecedent !== undefined) variables.conditionsPrecedent = conditionsPrecedent
    const fillStoredGap = (body: string, field: string, value: string | undefined): string => {
      if (typeof value !== "string" || value === "" || value.startsWith("[[GAP: ")) return body
      return body.split(gapPlaceholder(field)).join(value)
    }
    const slots = (Array.isArray(current.clauses) ? (current.clauses as ContractClauseSlot[]) : []).map((slot) => ({
      ...slot,
      body: fillStoredGap(
        fillStoredGap(slot.body, "warrantySet", variables.warrantySet),
        "conditionsPrecedent",
        variables.conditionsPrecedent
      ),
    }))
    const schedules = await wrapCharset(() => renderSchedules(scheduleIds, variables))
    const assembledBody = guardAssembledBody(
      joinAgreement(current.title as string, slots, schedules, type.contractTypeId, variables)
    )
    const bodySha256 = sha256Hex(assembledBody)
    try {
      const read = await adminDb().runTransaction(async (tx) => {
        const live = await tx.get(contracts().doc(contractId))
        const row = live.data()
        if (!row || row.firmId !== caller.firmId) throw notFound()
        await requireStillPermitted(tx, caller, "draft.edit", row.matterId as string)
        if (row.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
        if (!isKnownClassification(row.classification)) throw new HttpError(403, "clearance")
        if (!withinClearance(row.classification, caller.clearanceLevel)) throw notFound()
        const briefId = typeof row.briefId === "string" ? row.briefId : ""
        const briefSnap = briefId && isSafeDocId(briefId) ? await tx.get(briefs().doc(briefId)) : null
        const storedFields = ((briefSnap?.exists ? briefSnap.data()?.fields : undefined) ?? {}) as BriefInput
        const nextFields: BriefInput = {
          ...storedFields,
          agreementTypeId,
          ...(warrantySet !== undefined ? { warrantySet } : {}),
          ...(conditionsPrecedent !== undefined ? { conditionsPrecedent } : {}),
        }
        const gaps = detectGaps(nextFields)
        const stamp = Timestamp.now()
        const version = baseVersion + 1
        await audit.stage(tx, "allow", "ok")
        tx.create(versions().doc(`${contractId}_${version}`), {
          firmId: caller.firmId,
          matterId: row.matterId,
          contractId,
          version,
          title: row.title,
          assembledBody,
          bodySha256,
          clauses: slots,
          classification: row.classification,
          createdBy: caller.uid,
          createdAt: stamp,
        })
        const update = {
          assembledBody,
          currentVersion: version,
          currentBodySha256: bodySha256,
          variables,
          clauses: slots,
          schedules,
          gaps,
          updatedAt: stamp,
        }
        tx.update(live.ref, update)
        if (briefSnap?.exists && briefSnap.data()?.firmId === caller.firmId) {
          tx.update(briefSnap.ref, {
            includeScheduleIds: scheduleIds,
            fields: persistableFields(nextFields),
            gaps,
            updatedAt: stamp,
          })
        }
        return assembledRead(
          contractId,
          briefId,
          agreementTypeId,
          { ...row, ...update },
          assembledBody,
          slots,
          variables,
          gaps,
          schedules
        )
      })
      audit.committed()
      return read
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "contract_changed")
      throw err
    }
  },
}

export const exportAgreementOp: FirmOperation<{
  contractId: string
  format: "docx" | "pdf"
  filename: string
  mediaType: string
  bytesBase64: string
  verificationBanner: string
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contracts",
  run: async (session, data, audit) => exportContractOp.run(session, data, audit),
}
