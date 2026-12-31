/**
 * L11.3 Cross-Examination Question Builder HTTP ops.
 * Recomputes from submitted selections and stores nothing. Advisory and
 * download only. Deterministic path works without a provider.
 */

import type { Classification } from "@/platform/p1/types"
import { exportBytes, type ExportFormat } from "../../d4/contractMaker/exportBinary"
import { HttpError } from "../../http/errors"
import { requireOcrMatter, requireOcrRole, parseId, badBody, notFound } from "../../d3/ocr/access"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { extractFacts, findContradictionsAndAdmissions, findOmissions } from "./findings"
import { optionalP1Findings } from "./p1Findings"
import { applyOrder, questionsFromFindings, renderExportBody } from "./questions"
import { listCandidates, loadSource, maxLabel, parseSourceRef, unreadReports } from "./sources"
import type { CrossExamResult, CrossQuestion, Finding, SourceRef, WitnessInput, WitnessResult } from "./types"

const MAX_WITNESSES = 12
const MAX_FACTS = 40
const MAX_SOURCES = 16
const MAX_NAME = 120
const MAX_ISSUE = 400
const MAX_ORDER = 80

function parseFormat(value: unknown): ExportFormat {
  if (value === "pdf" || value === "docx") return value
  throw badBody()
}

function parseFactsInIssue(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_FACTS) throw badBody()
  const out: string[] = []
  for (const row of value) {
    if (typeof row !== "string") throw badBody()
    const trimmed = row.trim()
    if (trimmed === "") continue
    if (trimmed.length > MAX_ISSUE) throw badBody()
    out.push(trimmed)
  }
  return out
}

function parseIdList(value: unknown, cap: number): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > cap) throw badBody()
  const out: string[] = []
  for (const id of value) {
    if (!isSafeDocId(id)) throw badBody()
    out.push(id)
  }
  return out
}

function parseSourceList(value: unknown): SourceRef[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) throw badBody()
  const seen = new Set<string>()
  const out: SourceRef[] = []
  for (const row of value) {
    const ref = parseSourceRef(row)
    const key = `${ref.kind}:${ref.id}`
    if (seen.has(key)) throw badBody()
    seen.add(key)
    out.push(ref)
  }
  return out
}

function parseWitnesses(value: unknown): WitnessInput[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_WITNESSES) throw badBody()
  const out: WitnessInput[] = []
  const names = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const row = value[i]
    if (row === null || typeof row !== "object") throw badBody()
    const rec = row as Record<string, unknown>
    if (typeof rec.name !== "string") throw badBody()
    const name = rec.name.trim()
    if (name.length < 2 || name.length > MAX_NAME) throw badBody()
    const witnessId =
      typeof rec.witnessId === "string" && isSafeDocId(rec.witnessId) ? rec.witnessId : `w${i + 1}`
    if (names.has(witnessId)) throw badBody()
    names.add(witnessId)
    const statementsRaw = rec.statementIds ?? rec.statements
    const recordRaw = rec.recordIds ?? rec.record
    out.push({
      witnessId,
      name,
      statements: parseSourceList(statementsRaw),
      record: parseSourceList(recordRaw),
    })
  }
  return out
}

function parsePartyNames(value: unknown, witnesses: readonly WitnessInput[]): string[] {
  const names = witnesses.map((w) => w.name)
  if (value === undefined) return names
  if (!Array.isArray(value) || value.length > 20) throw badBody()
  for (const row of value) {
    if (typeof row !== "string" || row.trim() === "") throw badBody()
    names.push(row.trim())
  }
  return [...new Set(names)]
}

async function buildResult(caller: Caller, data: Data, audit: { classification: Classification }): Promise<CrossExamResult> {
  requireOcrRole(caller)
  const matterId = parseId(data.matterId, badBody())
  const matterLabel = await requireOcrMatter(caller, matterId)
  const witnesses = parseWitnesses(data.witnesses)
  const factsInIssue = parseFactsInIssue(data.factsInIssue)
  const partyNames = parsePartyNames(data.partyNames, witnesses)
  const order = parseIdList(data.order, MAX_ORDER)
  const dismissed = parseIdList(data.dismissed, MAX_ORDER)

  let classification = matterLabel
  const witnessResults: WitnessResult[] = []
  const allUnread: CrossExamResult["unread"] = []
  const allSources = []

  for (const witness of witnesses) {
    const statementSources = []
    const recordSources = []
    for (const ref of witness.statements) {
      const loaded = await loadSource(caller, matterId, ref, matterLabel)
      classification = maxLabel(classification, loaded.classification)
      statementSources.push(loaded)
      allSources.push(loaded)
    }
    for (const ref of witness.record) {
      const loaded = await loadSource(caller, matterId, ref, matterLabel)
      classification = maxLabel(classification, loaded.classification)
      recordSources.push(loaded)
      allSources.push(loaded)
    }
    if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
    const unread = unreadReports([...statementSources, ...recordSources])
    allUnread.push(...unread)
    const witnessFacts = statementSources.flatMap((s) => extractFacts(s))
    const recordFacts = recordSources.flatMap((s) => extractFacts(s))
    const findings: Finding[] = [
      ...findContradictionsAndAdmissions(witnessFacts, recordFacts),
      ...findOmissions(factsInIssue, statementSources, recordSources),
    ]
    const questions = questionsFromFindings({ witnessId: witness.witnessId, witnessName: witness.name, findings })
    witnessResults.push({
      witnessId: witness.witnessId,
      name: witness.name,
      findings,
      questions,
      unread,
    })
  }

  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  if (!isKnownClassification(classification)) throw notFound()

  const p1 = await optionalP1Findings({
    caller,
    matterId,
    classification,
    partyNames,
    sources: allSources,
  })

  const questions = applyOrder(
    witnessResults.flatMap((w) => w.questions),
    order,
    dismissed
  )
  const byWitness = new Map<string, CrossQuestion[]>()
  for (const q of questions) {
    const list = byWitness.get(q.witnessId) ?? []
    list.push(q)
    byWitness.set(q.witnessId, list)
  }
  for (const w of witnessResults) {
    w.questions = byWitness.get(w.witnessId) ?? []
  }

  audit.classification = classification
  return {
    matterId,
    classification,
    stored: false,
    filed: false,
    transmitted: false,
    advisory: true,
    path: p1.used ? "deterministic_plus_p1" : "deterministic",
    p1Used: p1.used,
    p1BlockedReason: p1.blockedReason,
    witnesses: witnessResults,
    questions,
    unread: allUnread,
  }
}

export const listCrossExamSourcesOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    requireOcrRole(caller)
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const matterLabel = await requireOcrMatter(caller, matterId)
    const candidates = await listCandidates(caller, matterId, matterLabel)
    audit.classification = matterLabel
    await audit.allow()
    return {
      matterId,
      classification: matterLabel,
      stored: false,
      filed: false,
      transmitted: false,
      candidates,
    }
  },
}

export const generateCrossQuestionsOp: FirmOperation<CrossExamResult> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const built = await buildResult(caller, data, audit)
    await audit.allow()
    return built
  },
}

export const reorderCrossQuestionsOp: FirmOperation<CrossExamResult> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const built = await buildResult(caller, data, audit)
    await audit.allow()
    return built
  },
}

export const exportCrossQuestionsOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "matter.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badBody())
    audit.target = `matters/${matterId}`
    const format = parseFormat(data.format)
    const built = await buildResult(caller, data, audit)
    const active = built.questions.filter((q) => q.dismissed !== true)
    if (active.length === 0) throw new HttpError(400, "invalid_body")
    const title = `Cross-examination questions ${matterId}`
    const body = renderExportBody(matterId, built.questions)
    const exported = exportBytes(format, title, body)
    await audit.allow()
    return {
      matterId,
      classification: built.classification,
      stored: false,
      filed: false,
      transmitted: false,
      advisory: true,
      filename: `cross-exam-${matterId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      format,
    }
  },
}
