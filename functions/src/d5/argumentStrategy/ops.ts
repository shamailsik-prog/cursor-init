/**
 * L11.2 Argument Strategist HTTP operations.
 * Recomputed from an existing argument set. Advisory and download only.
 * Deterministic path; no P1, no provider egress.
 * Bookkeeping writes (audit_log, idempotency digest, rate_limits) still occur
 * on the HTTP path; the module does not persist deployment plans.
 */

import type { Classification } from "@/platform/p1/types"
import { exportBytes } from "../../d4/contractMaker/exportBinary"
import { listTrialCandidates } from "../../d7/trialAnalyzer/sources"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { maxClassification } from "../knowledge/classify"
import {
  assertActiveTarget,
  badBody,
  badQuery,
  loadRecordSources,
  loadStrategySet,
  listVisibleSets,
  mapAccessError,
  notFound,
  toContentions,
} from "./access"
import { parseAddedContentions, parseExportFormat, parseLawyerResponses, parseOrder, parseRecordSelections } from "./parse"
import { buildPlan } from "./rank"
import { renderStrategyBody } from "./render"
import type { StrategyPlan } from "./types"

function parseMatterId(value: unknown, query: boolean): string {
  if (!isSafeDocId(value)) throw query ? badQuery() : badBody()
  return value
}

function parseSetId(value: unknown): string {
  if (!isSafeDocId(value)) throw badBody()
  return value
}

async function assemblePlan(caller: Caller, data: Data, audit: { classification: Classification }): Promise<StrategyPlan> {
  const matterId = parseMatterId(data.matterId, false)
  const setId = parseSetId(data.setId)
  const matterLabel = await assertActiveTarget(caller, matterId)
  const loaded = await loadStrategySet(caller, matterId, setId)
  const added = parseAddedContentions(data.contentions)
  const order = parseOrder(data.order, false)
  const lawyerResponses = parseLawyerResponses(data.lawyerResponses, false)
  const records = parseRecordSelections(data.recordSources, false)
  const loadedRecords = records.length > 0 ? await loadRecordSources(caller, matterId, records) : []
  const classification = maxClassification(matterLabel, loaded.classification, ...loadedRecords.map((row) => row.classification))
  if (!isKnownClassification(classification)) throw notFound()
  if (rankOf(caller.clearanceLevel) < rankOf(classification)) throw notFound()
  const contentions = [...toContentions(loaded.points), ...added]
  const knownIds = new Set(contentions.filter((row) => row.kind === "main").map((row) => row.pointId))
  for (const id of order) {
    if (!knownIds.has(id)) throw badBody()
  }
  const plan = buildPlan({
    matterId,
    setId,
    classification,
    contentions,
    recordTexts: loadedRecords.map((row) => row.text),
    order,
    lawyerResponses,
  })
  audit.classification = classification
  return plan
}

export const listStrategyInputsOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, true)
    audit.target = `matters/${matterId}`
    const classification = await assertActiveTarget(caller, matterId)
    const sets = await listVisibleSets(caller, matterId)
    let records: Array<Record<string, unknown>> = []
    try {
      records = await listTrialCandidates(caller, matterId)
    } catch (err) {
      mapAccessError(err)
    }
    audit.classification = classification
    await audit.allow()
    return {
      matterId,
      classification,
      stored: false,
      filed: false,
      transmitted: false,
      sets: sets.map((row) => ({
        setId: row.setId,
        noteId: row.noteId,
        proposition: row.proposition,
        currentVersion: row.currentVersion,
        classification: row.classification,
        pointCount: row.points.filter((point) => point.status !== "rejected").length,
      })),
      recordSources: records,
    }
  },
}

export const buildStrategyOp: FirmOperation<StrategyPlan> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, false)
    audit.target = `matters/${matterId}`
    const plan = await assemblePlan(caller, data, audit)
    await audit.allow()
    return plan
  },
}

export const exportStrategyOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseMatterId(data.matterId, false)
    audit.target = `matters/${matterId}`
    const format = parseExportFormat(data.format)
    const plan = await assemblePlan(caller, data, audit)
    const title = `Argument strategy ${matterId}`
    const body = renderStrategyBody(plan)
    const exported = exportBytes(format, title, body)
    await audit.allow()
    return {
      matterId,
      setId: plan.setId,
      classification: plan.classification,
      stored: false,
      filed: false,
      transmitted: false,
      advisory: true,
      filename: `argument-strategy-${matterId}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      format,
      lawNote: plan.lawNote,
    }
  },
}

export { parseRecordSelections }
