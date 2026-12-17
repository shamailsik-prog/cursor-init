/**
 * Module 25 — Contract Maker HTTP operations.
 *
 * Assembles a contract from the clause library (Module 30 firm templates, else
 * labelled synthetic seed). Permission reuses D4 draft actions on the matter:
 * create/insert `draft.create`/`draft.edit`, reads and export `draft.read`.
 */

import { createHash } from "node:crypto"
import { FieldPath, Timestamp, type DocumentData, type Query } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { DraftCharsetError, requireSupportedDraftBody, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"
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
  getClauseType,
  getContractType,
  isClauseTypeId,
  isContractTypeId,
  SYNTHETIC_SAMPLE_BANNER,
  ensureVerificationLabel,
  type ClauseProvenanceKind,
  type ClauseTypeId,
  type ContractTypeId,
  CLAUSE_TYPES,
  CONTRACT_TYPES,
} from "./clauseLibrary"
import { appendBriefRecord, appendScheduleBlock, assembleContract, instrumentFormOf, type AssembledClause } from "./assemble"
import { exportBytes, type ExportFormat } from "./exportBinary"
import { latestFirmClauseTemplate, loadFirmTemplateVersion } from "../templatesEngine/ops"
import { parseVariableMap, renderTemplate, type TemplateVariable } from "../templatesEngine/render"

const contracts = () => adminDb().collection("contracts")
const versions = () => adminDb().collection("contract_versions")
const matters = () => adminDb().collection("matters")

export const MAX_CONTRACT_BODY_BYTES = 900_000
const SCAN_BATCH = 100
const FREE_TEXT_FLOOR: Classification = "internal"
const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

export type ContractClauseSlot = {
  clauseTypeId: ClauseTypeId
  heading: string
  body: string
  provenanceKind: ClauseProvenanceKind
  templateId: string | null
  templateVersion: number | null
  sourceClassification: Classification | null
}

export type ContractView = {
  contractId: string
  matterId: string
  contractTypeId: ContractTypeId
  title: string
  classification: Classification
  currentVersion: number
  currentBodySha256: string
  createdBy: string
  createdAt: string | null
  updatedAt: string | null
}

export type ContractRead = ContractView & {
  assembledBody: string
  clauses: ContractClauseSlot[]
  variables: Record<string, string>
}

export type ContractTypeSummary = {
  id: ContractTypeId
  name: string
  description: string
  defaultClauseTypeIds: ClauseTypeId[]
}

export type ClauseTypeSummary = {
  id: ClauseTypeId
  name: string
  description: string
  variables: TemplateVariable[]
  sourceKind: "synthetic_seed"
  sampleBanner: string
}

function contractView(id: string, d: DocumentData): ContractView {
  return {
    contractId: id,
    matterId: d.matterId,
    contractTypeId: d.contractTypeId,
    title: d.title,
    classification: d.classification,
    currentVersion: d.currentVersion,
    currentBodySha256: d.currentBodySha256,
    createdBy: d.createdBy,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  }
}

function withinClearance(raw: unknown, clearance: Classification): boolean {
  return isKnownClassification(raw) && rankOf(raw) <= rankOf(clearance)
}

function strictest(labels: Classification[]): Classification {
  return labels.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a))
}

function labelsOf(slots: readonly ContractClauseSlot[]): Classification[] {
  return slots.flatMap((s) => (s.sourceClassification ? [s.sourceClassification] : []))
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

function raiseClassification(caller: Caller, current: Classification, extras: readonly Classification[]): Classification {
  const result = extras.length === 0 ? current : strictest([current, ...extras])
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

function parseClassification(value: unknown): Classification | undefined {
  if (value === undefined) return undefined
  if (!isKnownClassification(value)) throw bad("invalid_classification")
  return value
}

function parseContractId(value: unknown): string {
  if (typeof value !== "string" || value === "") throw bad("invalid_query")
  return value
}

function parseVersionNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw bad("invalid_version")
  return value
}

function slotsOf(raw: unknown): ContractClauseSlot[] {
  if (!Array.isArray(raw)) return []
  const out: ContractClauseSlot[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") continue
    const r = row as Record<string, unknown>
    if (typeof r.clauseTypeId !== "string" || !isClauseTypeId(r.clauseTypeId)) continue
    if (typeof r.body !== "string" || typeof r.heading !== "string") continue
    const kind = r.provenanceKind === "firm_template" ? "firm_template" : "synthetic_seed"
    out.push({
      clauseTypeId: r.clauseTypeId,
      heading: r.heading,
      body: r.body,
      provenanceKind: kind,
      templateId: typeof r.templateId === "string" ? r.templateId : null,
      templateVersion: typeof r.templateVersion === "number" ? r.templateVersion : null,
      sourceClassification: isKnownClassification(r.sourceClassification) ? r.sourceClassification : null,
    })
  }
  return out
}

function finishSlot(
  clauseTypeId: ClauseTypeId,
  heading: string,
  text: string,
  provenanceKind: ClauseProvenanceKind,
  templateId: string | null,
  templateVersion: number | null,
  sourceClassification: Classification | null
): ContractClauseSlot {
  let body = text
  try {
    body = requireSupportedDraftBody(body)
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
  if (provenanceKind === "firm_template") body = ensureVerificationLabel(body)
  return { clauseTypeId, heading, body, provenanceKind, templateId, templateVersion, sourceClassification }
}

async function renderSlot(
  caller: Caller,
  clauseTypeId: ClauseTypeId,
  values: Record<string, string>,
  preferredTemplateId: string | undefined,
  accessCeiling: Classification
): Promise<ContractClauseSlot> {
  const type = getClauseType(clauseTypeId)
  if (!type) throw bad("invalid_clause_type")

  const firm =
    preferredTemplateId !== undefined
      ? await loadFirmTemplateVersion(caller.firmId, preferredTemplateId, accessCeiling)
      : await latestFirmClauseTemplate(caller.firmId, clauseTypeId, accessCeiling)
  if (firm && (preferredTemplateId === undefined || firm.clauseTypeId === clauseTypeId || firm.clauseTypeId === null)) {
    const schema = firm.variables.length > 0 ? firm.variables : type.variables
    const rendered = renderTemplate(firm.body, schema, values)
    if (rendered.ok) {
      return finishSlot(clauseTypeId, type.name, rendered.text, "firm_template", firm.templateId, firm.version, firm.classification)
    }
  }

  const seed = renderTemplate(type.syntheticBody, type.variables, values)
  if (!seed.ok) {
    if (seed.error.code === "missing_variable") throw new HttpError(422, "missing_variable")
    if (seed.error.code === "unknown_variable") throw new HttpError(422, "unknown_variable")
    throw new HttpError(422, "malformed_template")
  }
  return finishSlot(clauseTypeId, type.name, seed.text, "synthetic_seed", null, null, null)
}

function schedulesOf(raw: unknown): Array<{ heading: string; body: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ heading: string; body: string }> = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const heading = (item as { heading?: unknown }).heading
    const body = (item as { body?: unknown }).body
    if (typeof heading === "string" && typeof body === "string") out.push({ heading, body })
  }
  return out
}

function assembledOf(
  title: string,
  slots: readonly ContractClauseSlot[],
  contractTypeId: ContractTypeId,
  schedules: readonly { heading: string; body: string }[] = [],
  variables: Record<string, string> = {},
  echoBriefRecord = false
): string {
  const clauses: AssembledClause[] = slots.map((s) => ({
    clauseTypeId: s.clauseTypeId,
    heading: s.heading,
    body: s.body,
    provenance: { kind: s.provenanceKind, templateId: s.templateId, templateVersion: s.templateVersion },
  }))
  let text = appendScheduleBlock(assembleContract(title, clauses, instrumentFormOf(contractTypeId)), schedules)
  if (echoBriefRecord) text = appendBriefRecord(text, variables)
  if (Buffer.byteLength(text, "utf8") > MAX_CONTRACT_BODY_BYTES) throw new HttpError(422, "draft_too_large")
  return text
}

function contractTypeOf(raw: unknown): ContractTypeId {
  if (typeof raw !== "string" || !isContractTypeId(raw)) throw bad("invalid_contract_type")
  return raw
}

async function loadContractForCaller(
  caller: Caller,
  contractId: string,
  action: "draft.read" | "draft.edit"
): Promise<{ id: string; data: DocumentData }> {
  if (!isSafeDocId(contractId)) throw notFound()
  const snap = await contracts().doc(contractId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || typeof data.matterId !== "string") throw notFound()
  await requireMatterAction(caller, action, data.matterId)
  if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  return { id: snap.id, data }
}

export const listContractTypesOp: FirmOperation<{ contractTypes: ContractTypeSummary[]; clauseTypes: ClauseTypeSummary[] }> = {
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
      contractTypes: CONTRACT_TYPES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        defaultClauseTypeIds: [...t.defaultClauseTypeIds],
      })),
      clauseTypes: CLAUSE_TYPES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        variables: [...t.variables],
        sourceKind: "synthetic_seed" as const,
        sampleBanner: SYNTHETIC_SAMPLE_BANNER,
      })),
    }
  },
}

export const createContractOp: FirmOperation<ContractRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.create",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    if (typeof data.contractTypeId !== "string" || !isContractTypeId(data.contractTypeId)) throw bad("invalid_contract_type")
    const contractType = getContractType(data.contractTypeId)!
    const title = parseTitle(data.title)
    const requested = parseClassification(data.classification)
    const parsedVars = parseVariableMap(data.variables)
    if ("error" in parsedVars) throw bad("invalid_variables")
    let clauseIds = [...contractType.defaultClauseTypeIds]
    if (data.clauseTypeIds !== undefined) {
      if (!Array.isArray(data.clauseTypeIds) || data.clauseTypeIds.length === 0 || data.clauseTypeIds.length > 80) {
        throw bad("invalid_clause_type")
      }
      clauseIds = []
      for (const id of data.clauseTypeIds) {
        if (typeof id !== "string" || !isClauseTypeId(id)) throw bad("invalid_clause_type")
        if (clauseIds.includes(id)) continue
        clauseIds.push(id)
      }
    }
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.create", matterId)
    const matter = (await matters().doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    classifyForMatter(caller, matter, requested)
    const accessCeiling = isKnownClassification(matter.classification) ? matter.classification : FREE_TEXT_FLOOR

    const slots: ContractClauseSlot[] = []
    for (const id of clauseIds) {
      slots.push(await renderSlot(caller, id, parsedVars, undefined, accessCeiling))
    }
    const assembledBody = assembledOf(title, slots, contractType.id)
    const bodySha256 = sha256Hex(assembledBody)
    const ref = contracts().doc()
    const contractId = ref.id
    audit.target = `contracts/${contractId}`

    const read = await adminDb().runTransaction(async (tx) => {
      const stamp = Timestamp.now()
      const current = await requireStillPermitted(tx, caller, "draft.create", matterId)
      const classification = classifyForMatter(caller, current, requested, labelsOf(slots))
      await audit.stage(tx, "allow", "ok")
      const row = {
        firmId: caller.firmId,
        matterId,
        contractTypeId: contractType.id,
        title,
        classification,
        currentVersion: 1,
        currentBodySha256: bodySha256,
        assembledBody,
        clauses: slots,
        variables: parsedVars,
        createdBy: caller.uid,
        createdAt: stamp,
        updatedAt: stamp,
      }
      tx.create(ref, row)
      tx.create(versions().doc(`${contractId}_1`), {
        firmId: caller.firmId,
        matterId,
        contractId,
        version: 1,
        title,
        assembledBody,
        bodySha256,
        clauses: slots,
        classification,
        createdBy: caller.uid,
        createdAt: stamp,
      })
      return {
        ...contractView(contractId, row),
        assembledBody,
        clauses: slots,
        variables: parsedVars,
      }
    })
    audit.committed()
    return read
  },
}

export const insertClauseOp: FirmOperation<ContractRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.edit",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const contractId = parseContractId(data.contractId)
    const baseVersion = parseVersionNumber(data.baseVersion)
    if (typeof data.clauseTypeId !== "string" || !isClauseTypeId(data.clauseTypeId)) throw bad("invalid_clause_type")
    const preferred = typeof data.templateId === "string" && data.templateId !== "" ? data.templateId : undefined
    audit.target = `contracts/${contractId}`
    const loaded = await loadContractForCaller(caller, contractId, "draft.edit")
    if (loaded.data.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
    const existing = slotsOf(loaded.data.clauses)
    if (existing.some((s) => s.clauseTypeId === data.clauseTypeId)) throw new HttpError(409, "clause_already_present")
    const values = (loaded.data.variables as Record<string, string>) ?? {}
    const extra = parseVariableMap(data.variables)
    if ("error" in extra) throw bad("invalid_variables")
    const merged = { ...values, ...extra }
    const accessCeiling = isKnownClassification(loaded.data.classification) ? loaded.data.classification : FREE_TEXT_FLOOR
    const loadCeiling = preferred !== undefined ? caller.clearanceLevel : accessCeiling
    const slot = await renderSlot(caller, data.clauseTypeId, merged, preferred, loadCeiling)
    const nextSlots = [...existing, slot]
    const title = loaded.data.title as string
    const assembledBody = assembledOf(
      title,
      nextSlots,
      contractTypeOf(loaded.data.contractTypeId),
      schedulesOf(loaded.data.schedules),
      merged,
      loaded.data.engine === "l12_1"
    )
    const bodySha256 = sha256Hex(assembledBody)
    try {
      const read = await adminDb().runTransaction(async (tx) => {
        const snap = await tx.get(contracts().doc(contractId))
        const current = snap.data()
        if (!current || current.firmId !== caller.firmId) throw notFound()
        await requireStillPermitted(tx, caller, "draft.edit", current.matterId as string)
        if (current.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
        if (!isKnownClassification(current.classification)) throw new HttpError(403, "clearance")
        if (!withinClearance(current.classification, caller.clearanceLevel)) throw notFound()
        const classification = raiseClassification(caller, current.classification, labelsOf(nextSlots))
        const stamp = Timestamp.now()
        const version = baseVersion + 1
        await audit.stage(tx, "allow", "ok")
        tx.create(versions().doc(`${contractId}_${version}`), {
          firmId: caller.firmId,
          matterId: current.matterId,
          contractId,
          version,
          title,
          assembledBody,
          bodySha256,
          clauses: nextSlots,
          classification,
          createdBy: caller.uid,
          createdAt: stamp,
        })
        const update = {
          clauses: nextSlots,
          assembledBody,
          currentVersion: version,
          currentBodySha256: bodySha256,
          variables: merged,
          classification,
          updatedAt: stamp,
        }
        tx.update(snap.ref, update)
        return {
          ...contractView(contractId, { ...current, ...update }),
          assembledBody,
          clauses: nextSlots,
          variables: merged,
        }
      })
      audit.committed()
      return read
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "contract_changed")
      throw err
    }
  },
}

export const applyTemplateOp: FirmOperation<ContractRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.edit",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const contractId = parseContractId(data.contractId)
    const templateId = parseContractId(data.templateId)
    const baseVersion = parseVersionNumber(data.baseVersion)
    audit.target = `contracts/${contractId}`
    const loaded = await loadContractForCaller(caller, contractId, "draft.edit")
    if (loaded.data.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
    const firm = await loadFirmTemplateVersion(caller.firmId, templateId, caller.clearanceLevel)
    if (!firm || !firm.clauseTypeId || !isClauseTypeId(firm.clauseTypeId)) throw notFound()
    const extra = parseVariableMap(data.variables)
    if ("error" in extra) throw bad("invalid_variables")
    const merged = { ...((loaded.data.variables as Record<string, string>) ?? {}), ...extra }
    const slot = await renderSlot(caller, firm.clauseTypeId, merged, templateId, caller.clearanceLevel)
    const existing = slotsOf(loaded.data.clauses)
    const idx = existing.findIndex((s) => s.clauseTypeId === firm.clauseTypeId)
    const nextSlots = idx >= 0 ? existing.map((s, i) => (i === idx ? slot : s)) : [...existing, slot]
    const title = loaded.data.title as string
    const assembledBody = assembledOf(
      title,
      nextSlots,
      contractTypeOf(loaded.data.contractTypeId),
      schedulesOf(loaded.data.schedules),
      merged,
      loaded.data.engine === "l12_1"
    )
    const bodySha256 = sha256Hex(assembledBody)
    try {
      const read = await adminDb().runTransaction(async (tx) => {
        const snap = await tx.get(contracts().doc(contractId))
        const current = snap.data()
        if (!current || current.firmId !== caller.firmId) throw notFound()
        await requireStillPermitted(tx, caller, "draft.edit", current.matterId as string)
        if (current.currentVersion !== baseVersion) throw new HttpError(409, "contract_changed")
        if (!isKnownClassification(current.classification)) throw new HttpError(403, "clearance")
        if (!withinClearance(current.classification, caller.clearanceLevel)) throw notFound()
        const classification = raiseClassification(caller, current.classification, labelsOf(nextSlots))
        const stamp = Timestamp.now()
        const version = baseVersion + 1
        await audit.stage(tx, "allow", "ok")
        tx.create(versions().doc(`${contractId}_${version}`), {
          firmId: caller.firmId,
          matterId: current.matterId,
          contractId,
          version,
          title,
          assembledBody,
          bodySha256,
          clauses: nextSlots,
          classification,
          createdBy: caller.uid,
          createdAt: stamp,
        })
        const update = {
          clauses: nextSlots,
          assembledBody,
          currentVersion: version,
          currentBodySha256: bodySha256,
          variables: merged,
          classification,
          updatedAt: stamp,
        }
        tx.update(snap.ref, update)
        return {
          ...contractView(contractId, { ...current, ...update }),
          assembledBody,
          clauses: nextSlots,
          variables: merged,
        }
      })
      audit.committed()
      return read
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "contract_changed")
      throw err
    }
  },
}

export const getContractOp: FirmOperation<ContractRead> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const contractId = parseContractId(data.contractId)
    const loaded = await loadContractForCaller(caller, contractId, "draft.read")
    audit.target = `contracts/${contractId}`
    await audit.allow()
    return {
      ...contractView(contractId, loaded.data),
      assembledBody: loaded.data.assembledBody as string,
      clauses: slotsOf(loaded.data.clauses),
      variables: (loaded.data.variables as Record<string, string>) ?? {},
    }
  },
}

function parseTimeCursor(cursor: string): { updatedAt: Timestamp; id: string } {
  const { sortKey, id } = decodeCursor(cursor)
  const parts = /^(\d{1,12})\.(\d{1,9})$/.exec(sortKey)
  if (!parts || !isSafeDocId(id)) throw bad("invalid_cursor")
  const [seconds, nanos] = [Number(parts[1]), Number(parts[2])]
  try {
    return { updatedAt: new Timestamp(seconds, nanos), id }
  } catch {
    throw bad("invalid_cursor")
  }
}

export const listContractsOp: FirmOperation<Page<ContractView>> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const matterId = data.matterId
    if (typeof matterId !== "string" || matterId === "") throw bad("matter_required")
    const { limit, cursor } = parsePage(data)
    let after = cursor === null ? null : parseTimeCursor(cursor)
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.read", matterId)
    const items: Array<{ id: string; row: DocumentData }> = []
    let more = false
    for (;;) {
      let q: Query = contracts()
        .where("firmId", "==", caller.firmId)
        .where("matterId", "==", matterId)
        .orderBy("updatedAt", "desc")
        .orderBy(FieldPath.documentId(), "desc")
      if (after) q = q.startAfter(after.updatedAt, after.id)
      const snap = await q.limit(SCAN_BATCH).get()
      for (const doc of snap.docs) {
        if (!withinClearance(doc.data().classification, caller.clearanceLevel)) continue
        if (items.length === limit) {
          more = true
          break
        }
        items.push({ id: doc.id, row: doc.data() })
      }
      if (more || snap.size < SCAN_BATCH) break
      const last = snap.docs[snap.docs.length - 1]!
      after = { updatedAt: last.data().updatedAt as Timestamp, id: last.id }
    }
    await audit.allow()
    const last = items[items.length - 1]
    const lastStamp = last?.row.updatedAt as Timestamp | undefined
    return {
      items: items.map(({ id, row }) => contractView(id, row)),
      nextCursor: more && last && lastStamp ? encodeCursor(`${lastStamp.seconds}.${lastStamp.nanoseconds}`, last.id) : null,
    }
  },
}

export const exportContractOp: FirmOperation<{
  contractId: string
  format: ExportFormat
  filename: string
  mediaType: string
  bytesBase64: string
  verificationBanner: string
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "contracts",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const contractId = parseContractId(data.contractId)
    const formatRaw = data.format
    if (formatRaw !== "docx" && formatRaw !== "pdf") throw bad("invalid_format")
    const loaded = await loadContractForCaller(caller, contractId, "draft.read")
    audit.target = `contracts/${contractId}`
    const title = loaded.data.title as string
    const assembledBody = loaded.data.assembledBody as string
    const exported = exportBytes(formatRaw, title, assembledBody)
    await audit.allow()
    return {
      contractId,
      format: formatRaw,
      filename: `${contractId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      verificationBanner: SYNTHETIC_SAMPLE_BANNER,
    }
  },
}
