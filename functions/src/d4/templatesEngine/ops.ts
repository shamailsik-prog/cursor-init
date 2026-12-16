/**
 * Module 30 — Templates Engine HTTP operations.
 *
 * Firm-level templates with versions. Writes are Cloud Functions only.
 * Create, update, approve and delete require `template.manage` (partner only).
 * Reads stay `doctype.read`. Auto-assembly uses only partner-approved templates.
 * Facts never live in a template: variables are placeholders only.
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
import { ensureVerificationLabel, getClauseType, getContractType } from "../contractMaker/clauseLibrary"
import { isTemplateVariableName, validateTemplateAgainstSchema, type TemplateVariable } from "./render"

const templates = () => adminDb().collection("firm_templates")
const versions = () => adminDb().collection("firm_template_versions")

export const MAX_TEMPLATE_BODY_BYTES = 200_000
const SCAN_BATCH = 100
const FREE_TEXT_FLOOR: Classification = "internal"
const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

export type TemplateView = {
  templateId: string
  name: string
  clauseTypeId: string | null
  contractTypeId: string | null
  classification: Classification
  approved: boolean
  currentVersion: number
  currentBodySha256: string
  createdBy: string
  createdAt: string | null
  updatedAt: string | null
  approvedBy: string | null
  approvedAt: string | null
}

export type TemplateRead = TemplateView & {
  version: number
  body: string
  variables: TemplateVariable[]
  sourceKind: "firm_template"
}

export type LoadedFirmTemplate = {
  templateId: string
  version: number
  body: string
  variables: TemplateVariable[]
  clauseTypeId: string | null
  classification: Classification
  approved: boolean
}

function schemaKey(vars: readonly TemplateVariable[]): string {
  return JSON.stringify(vars.map((v) => ({ name: v.name, required: v.required, description: v.description })))
}

function templateView(id: string, d: DocumentData): TemplateView {
  return {
    templateId: id,
    name: d.name,
    clauseTypeId: typeof d.clauseTypeId === "string" ? d.clauseTypeId : null,
    contractTypeId: typeof d.contractTypeId === "string" ? d.contractTypeId : null,
    classification: d.classification,
    approved: d.approved === true,
    currentVersion: d.currentVersion,
    currentBodySha256: d.currentBodySha256,
    createdBy: d.createdBy,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
    approvedBy: typeof d.approvedBy === "string" ? d.approvedBy : null,
    approvedAt: iso(d.approvedAt),
  }
}

function assertDeclaredVariables(body: string, variables: TemplateVariable[]): void {
  const checked = validateTemplateAgainstSchema(body, variables)
  if (checked.ok) return
  if (checked.error.code === "unknown_variable") throw bad("undeclared_variable")
  throw bad("invalid_template")
}

function stampBody(body: string): string {
  return ensureVerificationLabel(body)
}

function parseName(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw bad("invalid_title")
  try {
    const name = requireSupportedDraftTitle(value.trim()).trim()
    if (name === "") throw bad("invalid_title")
    return name
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function parseBody(value: unknown): string {
  if (typeof value !== "string") throw bad("invalid_body")
  try {
    const body = requireSupportedDraftBody(value)
    if (Buffer.byteLength(body, "utf8") > MAX_TEMPLATE_BODY_BYTES) throw new HttpError(422, "draft_too_large")
    return body
  } catch (err) {
    if (err instanceof DraftCharsetError) throw new HttpError(422, err.code)
    throw err
  }
}

function parseSchema(raw: unknown): TemplateVariable[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 80) throw bad("invalid_variables")
  const seen = new Set<string>()
  const out: TemplateVariable[] = []
  for (const row of raw) {
    if (row === null || typeof row !== "object") throw bad("invalid_variables")
    const { name, required, description } = row as Record<string, unknown>
    if (typeof name !== "string" || !isTemplateVariableName(name) || seen.has(name)) throw bad("invalid_variables")
    if (typeof required !== "boolean") throw bad("invalid_variables")
    if (typeof description !== "string" || description.length > 300) throw bad("invalid_variables")
    seen.add(name)
    out.push({ name, required, description })
  }
  return out
}

function parseOptionalType(
  clauseTypeId: unknown,
  contractTypeId: unknown
): { clauseTypeId: string | null; contractTypeId: string | null } {
  const clause = clauseTypeId === undefined || clauseTypeId === null || clauseTypeId === "" ? null : clauseTypeId
  const contract = contractTypeId === undefined || contractTypeId === null || contractTypeId === "" ? null : contractTypeId
  if (clause !== null) {
    if (typeof clause !== "string" || getClauseType(clause) === null) throw bad("invalid_clause_type")
  }
  if (contract !== null) {
    if (typeof contract !== "string" || getContractType(contract) === null) throw bad("invalid_contract_type")
  }
  if (clause === null && contract === null) throw bad("template_type_required")
  return { clauseTypeId: clause as string | null, contractTypeId: contract as string | null }
}

function parseClassification(value: unknown): Classification | undefined {
  if (value === undefined) return undefined
  if (!isKnownClassification(value)) throw bad("invalid_classification")
  return value
}

function classifyTemplate(caller: Caller, requested: Classification | undefined): Classification {
  const result = requested === undefined ? FREE_TEXT_FLOOR : rankOf(requested) > rankOf(FREE_TEXT_FLOOR) ? requested : FREE_TEXT_FLOOR
  if (rankOf(caller.clearanceLevel) < rankOf(result)) throw new HttpError(403, "clearance")
  return result
}

function parseTemplateId(value: unknown): string {
  if (typeof value !== "string" || value === "") throw bad("invalid_query")
  return value
}

function parseVersionNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw bad("invalid_version")
  return value
}

function withinClearance(raw: unknown, clearance: Classification): boolean {
  return isKnownClassification(raw) && rankOf(raw) <= rankOf(clearance)
}

async function loadTemplate(caller: Caller, templateId: string): Promise<{ id: string; data: DocumentData }> {
  if (!isSafeDocId(templateId)) throw notFound()
  const snap = await templates().doc(templateId).get()
  const data = snap.data()
  if (!data || data.firmId !== caller.firmId || !withinClearance(data.classification, caller.clearanceLevel)) throw notFound()
  return { id: snap.id, data }
}

export const createTemplateOp: FirmOperation<TemplateView> = {
  auth: "firm",
  kind: "general",
  action: "template.manage",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    await requirePermission(caller, "template.manage")
    const name = parseName(data.name)
    const variables = parseSchema(data.variables)
    const body = stampBody(parseBody(data.body))
    assertDeclaredVariables(body, variables)
    const types = parseOptionalType(data.clauseTypeId, data.contractTypeId)
    const classification = classifyTemplate(caller, parseClassification(data.classification))

    const ref = templates().doc()
    const templateId = ref.id
    audit.target = `firm_templates/${templateId}`
    const bodySha256 = sha256Hex(body)
    const stamp = Timestamp.now()
    const view = await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
      const row = {
        firmId: caller.firmId,
        name,
        ...types,
        classification,
        approved: false,
        approvedBy: null,
        approvedAt: null,
        currentVersion: 1,
        currentBodySha256: bodySha256,
        createdBy: caller.uid,
        createdAt: stamp,
        updatedAt: stamp,
      }
      tx.create(ref, row)
      tx.create(versions().doc(`${templateId}_1`), {
        firmId: caller.firmId,
        templateId,
        version: 1,
        name,
        body,
        variables,
        classification,
        createdBy: caller.uid,
        createdAt: stamp,
      })
      return templateView(templateId, row)
    })
    audit.committed()
    return view
  },
}

export const updateTemplateOp: FirmOperation<{ saved: boolean; template: TemplateView }> = {
  auth: "firm",
  kind: "general",
  action: "template.manage",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    await requirePermission(caller, "template.manage")
    const templateId = parseTemplateId(data.templateId)
    const baseVersion = parseVersionNumber(data.baseVersion)
    const name = parseName(data.name)
    const variables = parseSchema(data.variables)
    const body = stampBody(parseBody(data.body))
    assertDeclaredVariables(body, variables)
    audit.target = `firm_templates/${templateId}`
    const loaded = await loadTemplate(caller, templateId)
    if (loaded.data.currentVersion !== baseVersion) throw new HttpError(409, "template_changed")
    const bodySha256 = sha256Hex(body)
    try {
      const out = await adminDb().runTransaction(async (tx) => {
        const snap = await tx.get(templates().doc(templateId))
        const current = snap.data()
        if (!current || current.firmId !== caller.firmId) throw notFound()
        if (current.currentVersion !== baseVersion) throw new HttpError(409, "template_changed")
        const verSnap = await tx.get(versions().doc(`${templateId}_${baseVersion}`))
        const storedVars = Array.isArray(verSnap.data()?.variables) ? (verSnap.data()!.variables as TemplateVariable[]) : []
        if (current.name === name && current.currentBodySha256 === bodySha256 && schemaKey(storedVars) === schemaKey(variables)) {
          await audit.stage(tx, "allow", "ok")
          return { saved: false, template: templateView(templateId, current) }
        }
        const stamp = Timestamp.now()
        const version = baseVersion + 1
        const classification = current.classification as Classification
        if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw new HttpError(403, "clearance")
        await audit.stage(tx, "allow", "ok")
        tx.create(versions().doc(`${templateId}_${version}`), {
          firmId: caller.firmId,
          templateId,
          version,
          name,
          body,
          variables,
          classification,
          createdBy: caller.uid,
          createdAt: stamp,
        })
        const update = {
          name,
          currentVersion: version,
          currentBodySha256: bodySha256,
          updatedAt: stamp,
          approved: false,
          approvedBy: null,
          approvedAt: null,
        }
        tx.update(snap.ref, update)
        return { saved: true, template: templateView(templateId, { ...current, ...update }) }
      })
      audit.committed()
      return out
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "template_changed")
      throw err
    }
  },
}

export const approveTemplateOp: FirmOperation<{ saved: boolean; template: TemplateView }> = {
  auth: "firm",
  kind: "general",
  action: "template.manage",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    await requirePermission(caller, "template.manage")
    const templateId = parseTemplateId(data.templateId)
    audit.target = `firm_templates/${templateId}`
    const loaded = await loadTemplate(caller, templateId)
    if (loaded.data.approved === true) {
      await audit.allow()
      return { saved: false, template: templateView(templateId, loaded.data) }
    }
    try {
      const out = await adminDb().runTransaction(async (tx) => {
        const snap = await tx.get(templates().doc(templateId))
        const current = snap.data()
        if (!current || current.firmId !== caller.firmId) throw notFound()
        if (current.approved === true) {
          await audit.stage(tx, "allow", "ok")
          return { saved: false, template: templateView(templateId, current) }
        }
        const stamp = Timestamp.now()
        const update = { approved: true, approvedBy: caller.uid, approvedAt: stamp, updatedAt: stamp }
        await audit.stage(tx, "allow", "ok")
        tx.update(snap.ref, update)
        return { saved: true, template: templateView(templateId, { ...current, ...update }) }
      })
      audit.committed()
      return out
    } catch (err) {
      if (isContentionAbort(err)) throw new HttpError(409, "template_changed")
      throw err
    }
  },
}

export const deleteTemplateOp: FirmOperation<{ deleted: boolean; templateId: string }> = {
  auth: "firm",
  kind: "general",
  action: "template.manage",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    await requirePermission(caller, "template.manage")
    const templateId = parseTemplateId(data.templateId)
    audit.target = `firm_templates/${templateId}`
    const loaded = await loadTemplate(caller, templateId)
    const currentVersion = loaded.data.currentVersion
    if (typeof currentVersion !== "number" || !Number.isSafeInteger(currentVersion) || currentVersion < 1) throw notFound()
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(templates().doc(templateId))
      const current = snap.data()
      if (!current || current.firmId !== caller.firmId) throw notFound()
      await audit.stage(tx, "allow", "ok")
      tx.delete(snap.ref)
      for (let n = 1; n <= currentVersion; n++) tx.delete(versions().doc(`${templateId}_${n}`))
    })
    audit.committed()
    return { deleted: true, templateId }
  },
}

export const getTemplateOp: FirmOperation<TemplateRead> = {
  auth: "firm",
  kind: "general",
  action: "doctype.read",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const templateId = parseTemplateId(data.templateId)
    await requirePermission(caller, "doctype.read")
    const loaded = await loadTemplate(caller, templateId)
    const versionRaw = data.version
    const version =
      versionRaw === undefined || versionRaw === ""
        ? (loaded.data.currentVersion as number)
        : typeof versionRaw === "string" && /^[1-9]\d{0,8}$/.test(versionRaw)
          ? Number(versionRaw)
          : (() => {
              throw bad("invalid_version")
            })()
    const ver = (await versions().doc(`${templateId}_${version}`).get()).data()
    if (!ver || ver.firmId !== caller.firmId) throw notFound()
    audit.target = `firm_templates/${templateId}`
    await audit.allow()
    return {
      ...templateView(templateId, loaded.data),
      version,
      body: ver.body as string,
      variables: Array.isArray(ver.variables) ? (ver.variables as TemplateVariable[]) : [],
      sourceKind: "firm_template",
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

export const listTemplatesOp: FirmOperation<Page<TemplateView>> = {
  auth: "firm",
  kind: "general",
  action: "doctype.read",
  target: "firm_templates",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const { limit, cursor } = parsePage(data)
    const clauseFilter = typeof data.clauseTypeId === "string" && data.clauseTypeId !== "" ? data.clauseTypeId : null
    const contractFilter = typeof data.contractTypeId === "string" && data.contractTypeId !== "" ? data.contractTypeId : null
    if (clauseFilter && getClauseType(clauseFilter) === null) throw bad("invalid_clause_type")
    if (contractFilter && getContractType(contractFilter) === null) throw bad("invalid_contract_type")
    const qText = typeof data.q === "string" && data.q.length <= 100 ? data.q.toLowerCase() : data.q === undefined || data.q === "" ? "" : null
    if (qText === null) throw bad("invalid_query")
    let after = cursor === null ? null : parseTimeCursor(cursor)
    await requirePermission(caller, "doctype.read")

    const items: Array<{ id: string; row: DocumentData }> = []
    let more = false
    for (;;) {
      let q: Query = templates().where("firmId", "==", caller.firmId).orderBy("updatedAt", "desc").orderBy(FieldPath.documentId(), "desc")
      if (after) q = q.startAfter(after.updatedAt, after.id)
      const snap = await q.limit(SCAN_BATCH).get()
      for (const doc of snap.docs) {
        const row = doc.data()
        if (!withinClearance(row.classification, caller.clearanceLevel)) continue
        if (clauseFilter && row.clauseTypeId !== clauseFilter) continue
        if (contractFilter && row.contractTypeId !== contractFilter) continue
        if (qText && typeof row.name === "string" && !row.name.toLowerCase().includes(qText)) continue
        if (items.length === limit) {
          more = true
          break
        }
        items.push({ id: doc.id, row })
      }
      if (more || snap.size < SCAN_BATCH) break
      const last = snap.docs[snap.docs.length - 1]!
      after = { updatedAt: last.data().updatedAt as Timestamp, id: last.id }
    }
    await audit.allow()
    const last = items[items.length - 1]
    const lastStamp = last?.row.updatedAt as Timestamp | undefined
    return {
      items: items.map(({ id, row }) => templateView(id, row)),
      nextCursor: more && last && lastStamp ? encodeCursor(`${lastStamp.seconds}.${lastStamp.nanoseconds}`, last.id) : null,
    }
  },
}

function loadedFrom(id: string, row: DocumentData, ver: DocumentData, version: number): LoadedFirmTemplate {
  return {
    templateId: id,
    version,
    body: ver.body as string,
    variables: Array.isArray(ver.variables) ? (ver.variables as TemplateVariable[]) : [],
    clauseTypeId: typeof row.clauseTypeId === "string" ? row.clauseTypeId : null,
    classification: row.classification as Classification,
    approved: row.approved === true,
  }
}

function usableForAssembly(row: DocumentData, accessCeiling: Classification): boolean {
  return (
    row.approved === true &&
    isKnownClassification(row.classification) &&
    withinClearance(row.classification, accessCeiling)
  )
}

/** Latest partner-approved firm template at or below the matter's label, or null. */
export async function latestFirmClauseTemplate(
  firmId: string,
  clauseTypeId: string,
  accessCeiling: Classification
): Promise<LoadedFirmTemplate | null> {
  const snap = await templates()
    .where("firmId", "==", firmId)
    .where("clauseTypeId", "==", clauseTypeId)
    .orderBy("updatedAt", "desc")
    .limit(25)
    .get()
  for (const doc of snap.docs) {
    const row = doc.data()
    if (!usableForAssembly(row, accessCeiling)) continue
    const ver = (await versions().doc(`${doc.id}_${row.currentVersion}`).get()).data()
    if (!ver) continue
    return loadedFrom(doc.id, row, ver, row.currentVersion as number)
  }
  return null
}

export async function loadFirmTemplateVersion(
  firmId: string,
  templateId: string,
  accessCeiling: Classification,
  version?: number
): Promise<LoadedFirmTemplate | null> {
  if (!isSafeDocId(templateId)) return null
  const row = (await templates().doc(templateId).get()).data()
  if (!row || row.firmId !== firmId || !usableForAssembly(row, accessCeiling)) return null
  const n = version ?? (row.currentVersion as number)
  const ver = (await versions().doc(`${templateId}_${n}`).get()).data()
  if (!ver || ver.firmId !== firmId) return null
  return loadedFrom(templateId, row, ver, n)
}
