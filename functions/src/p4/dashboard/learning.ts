import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { versionId } from "../../d4/drafts"
import { KNOWLEDGE_SOURCES } from "../../d5/knowledge/types"
import { maxClassification } from "../../d5/knowledge/classify"
import { adminDb } from "../../admin"
import type { Caller } from "../../p5/auth"
import { isSafeDocId } from "../../p5/common"
import {
  KNOWLEDGE_SCOPES,
  LEARNING_WINDOW_MS,
  NON_DRAFT_SOURCE_KINDS,
  REQUIRES_VERIFICATION,
  SCAN_CAP,
  SOURCE_KINDS,
  STYLE_SCOPES,
  STYLE_STATUSES,
  type CountAge,
  type LearningStats,
} from "./types"
import { foldMatterItem, storedLabel, withinClearance, type LabelCache, type MemberCache } from "./access"

function createdMs(value: unknown): number | null {
  if (value instanceof Timestamp) return value.toMillis()
  if (typeof value === "number" && Number.isFinite(value)) return value
  return null
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

function countAge(times: number[], truncated: boolean, nowMs: number): CountAge {
  if (times.length === 0) {
    return { count: 0, oldestCreatedAt: null, newestCreatedAt: null, last7Days: 0, truncated }
  }
  const oldest = Math.min(...times)
  const newest = Math.max(...times)
  const last7Days = times.filter((ms) => nowMs - ms <= LEARNING_WINDOW_MS).length
  return {
    count: times.length,
    oldestCreatedAt: iso(oldest),
    newestCreatedAt: iso(newest),
    last7Days,
    truncated,
  }
}

function knownScope(value: unknown): value is (typeof STYLE_SCOPES)[number] {
  return typeof value === "string" && (STYLE_SCOPES as readonly string[]).includes(value)
}

function knownStatus(value: unknown): boolean {
  return typeof value === "string" && (STYLE_STATUSES as readonly string[]).includes(value)
}

function knowledgeScope(value: unknown): (typeof KNOWLEDGE_SCOPES)[number] | null {
  return typeof value === "string" && (KNOWLEDGE_SCOPES as readonly string[]).includes(value)
    ? (value as (typeof KNOWLEDGE_SCOPES)[number])
    : null
}

function sourceKind(value: unknown): (typeof SOURCE_KINDS)[number] | null {
  return typeof value === "string" && (SOURCE_KINDS as readonly string[]).includes(value)
    ? (value as (typeof SOURCE_KINDS)[number])
    : null
}

async function styleVisible(caller: Caller, row: DocumentData): Promise<boolean> {
  if (row.firmId !== caller.firmId) return false
  const label = storedLabel(row)
  if (label === null || !withinClearance(label, caller.clearanceLevel)) return false
  if (!knownScope(row.scope) || !knownStatus(row.status)) return false
  if (row.scope === "partner") {
    return typeof row.partnerUserId === "string" && row.partnerUserId === caller.uid
  }
  return row.scope === "firm"
}

async function liveDraftLabel(
  caller: Caller,
  draftId: string,
  cache: Map<string, import("@/platform/p1/types").Classification | null>
): Promise<import("@/platform/p1/types").Classification | null> {
  if (cache.has(draftId)) return cache.get(draftId) ?? null
  let live: import("@/platform/p1/types").Classification | null = null
  if (isSafeDocId(draftId)) {
    const snap = await adminDb().collection("drafts").doc(draftId).get()
    const row = snap.data()
    if (row && row.firmId === caller.firmId) {
      const stored = storedLabel(row)
      const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
      const vSnap = await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()
      const vRow = vSnap.data()
      const versionLabel = vRow && vRow.firmId === caller.firmId ? storedLabel(vRow) : null
      if (stored !== null && versionLabel !== null) live = maxClassification(stored, versionLabel)
    }
  }
  cache.set(draftId, live)
  return live
}

async function knowledgeVisible(
  caller: Caller,
  row: DocumentData,
  labels: LabelCache,
  members: MemberCache,
  drafts: Map<string, import("@/platform/p1/types").Classification | null>
): Promise<import("@/platform/p1/types").Classification | null> {
  if (row.firmId !== caller.firmId) return null
  const stored = storedLabel(row)
  if (stored === null) return null
  const kind = sourceKind(row.kind)
  if (kind === null) return null
  let live = stored
  if (kind === "draft") {
    const draftId = typeof row.draftId === "string" ? row.draftId : ""
    const draftLive = await liveDraftLabel(caller, draftId, drafts)
    if (draftLive === null) return null
    live = maxClassification(stored, draftLive)
  } else if (!(NON_DRAFT_SOURCE_KINDS as readonly string[]).includes(kind)) {
    return null
  }
  const scope = knowledgeScope(row.scope)
  if (scope === null) return null
  if (scope === "firm") {
    if (!(Object.hasOwn(row, "matterId") && row.matterId === null)) return null
    if (!withinClearance(live, caller.clearanceLevel)) return null
    return live
  }
  if (typeof row.matterId !== "string" || row.matterId === "") return null
  return foldMatterItem(caller, row.matterId, live, labels, members)
}

export async function loadLearning(
  caller: Caller,
  nowMs: number,
  labels: LabelCache,
  members: MemberCache
): Promise<LearningStats> {
  const styleSnap = await adminDb().collection("firm_style_profiles").where("firmId", "==", caller.firmId).limit(SCAN_CAP).get()
  const styleTimes: number[] = []
  for (const doc of styleSnap.docs) {
    const row = doc.data()
    if (!(await styleVisible(caller, row))) continue
    const ms = createdMs(row.createdAt)
    if (ms !== null) styleTimes.push(ms)
    else styleTimes.push(0)
  }

  const knowledgeSnap = await adminDb().collection(KNOWLEDGE_SOURCES).where("firmId", "==", caller.firmId).limit(SCAN_CAP).get()
  const knowledgeTimes: number[] = []
  const drafts = new Map<string, import("@/platform/p1/types").Classification | null>()
  for (const doc of knowledgeSnap.docs) {
    const row = doc.data()
    const live = await knowledgeVisible(caller, row, labels, members, drafts)
    if (live === null) continue
    const ms = createdMs(row.createdAt)
    if (ms !== null) knowledgeTimes.push(ms)
    else knowledgeTimes.push(0)
  }

  return {
    styleProfiles: countAge(styleTimes, styleSnap.size >= SCAN_CAP, nowMs),
    knowledgeSources: countAge(knowledgeTimes, knowledgeSnap.size >= SCAN_CAP, nowMs),
    note: `Counts of items this caller may read. No maturity score. Learned content is not legal advice ${REQUIRES_VERIFICATION}.`,
  }
}
