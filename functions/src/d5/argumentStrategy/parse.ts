import type { ArgumentPointKind, ArgumentPointStatus } from "@/services/d5-1/argumentDraft"
import { isSafeDocId } from "../../p5/common"
import type { TrialSelection } from "../../d7/trialAnalyzer/sources"
import { parseKind } from "../../d7/trialAnalyzer/sources"
import { badBody, knownKind, knownStatus, notFound } from "./access"
import type { StrategyContention } from "./types"

const MAX_ADDED = 20
const MAX_ORDER = 80
const MAX_RECORDS = 16
const MAX_HEADING = 240
const MAX_BODY = 4000
const MAX_RESPONSE = 2000
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/

function cleanText(value: unknown, max: number, replay: boolean): string {
  if (typeof value !== "string") throw replay ? notFound() : badBody()
  const text = value.trim()
  if (text === "" || text.length > max || CONTROL.test(text)) throw replay ? notFound() : badBody()
  return text
}

export function parseOrder(value: unknown, replay: boolean): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ORDER) throw replay ? notFound() : badBody()
  const out: string[] = []
  for (const id of value) {
    if (!isSafeDocId(id)) throw replay ? notFound() : badBody()
    out.push(id)
  }
  return out
}

export function parseLawyerResponses(value: unknown, replay: boolean): Record<string, string> {
  if (value === undefined) return {}
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw replay ? notFound() : badBody()
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isSafeDocId(key)) throw replay ? notFound() : badBody()
    out[key] = cleanText(raw, MAX_RESPONSE, replay)
  }
  return out
}

export function parseRecordSelections(value: unknown, replay: boolean): TrialSelection[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_RECORDS) throw replay ? notFound() : badBody()
  const seen = new Set<string>()
  const out: TrialSelection[] = []
  for (const row of value) {
    if (row === null || typeof row !== "object") throw replay ? notFound() : badBody()
    const rec = row as Record<string, unknown>
    let kind
    try {
      kind = parseKind(rec.kind)
    } catch {
      throw replay ? notFound() : badBody()
    }
    if (!isSafeDocId(rec.id)) throw replay ? notFound() : badBody()
    const key = `${kind}:${rec.id}`
    if (seen.has(key)) throw replay ? notFound() : badBody()
    seen.add(key)
    out.push({ kind, id: rec.id, confirmedPage: null, transcription: null })
  }
  return out
}

export function parseAddedContentions(value: unknown): StrategyContention[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ADDED) throw badBody()
  const out: StrategyContention[] = []
  const seen = new Set<string>()
  for (const row of value) {
    if (row === null || typeof row !== "object") throw badBody()
    const rec = row as Record<string, unknown>
    if (!isSafeDocId(rec.pointId) || seen.has(rec.pointId)) throw badBody()
    seen.add(rec.pointId)
    const kind: ArgumentPointKind | null = rec.kind === undefined ? "main" : knownKind(rec.kind)
    const status: ArgumentPointStatus | null = rec.status === undefined ? "accepted" : knownStatus(rec.status)
    if (kind === null || status === null || status === "rejected") throw badBody()
    if (kind !== "main") throw badBody()
    out.push({
      pointId: rec.pointId,
      kind,
      heading: cleanText(rec.heading, MAX_HEADING, false),
      body: cleanText(rec.body, MAX_BODY, false),
      status,
      authorities: [],
      linkedPointId: null,
      lawyerAdded: true,
    })
  }
  return out
}

export function parseExportFormat(value: unknown): "pdf" | "docx" {
  if (value === "pdf" || value === "docx") return value
  throw badBody()
}
