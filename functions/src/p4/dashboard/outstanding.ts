import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { versionId } from "../../d4/drafts"
import { maxClassification } from "../../d5/knowledge/classify"
import { adminDb } from "../../admin"
import type { Caller } from "../../p5/auth"
import { isSafeDocId } from "../../p5/common"
import {
  AWAITING_DRAFT_STATUS,
  OPEN_FOLLOW_UP_STATUSES,
  PAGE_LIMIT,
  SCAN_CAP,
  type OutstandingDraft,
  type OutstandingFollowUp,
  type OutstandingPanel,
} from "./types"
import { foldMatterItem, storedLabel, withinClearance, type LabelCache, type MemberCache } from "./access"

function dueOnOf(row: DocumentData): string | null {
  if (typeof row.dueOn === "string" && row.dueOn !== "") return row.dueOn
  if (typeof row.deadline === "string" && row.deadline !== "") return row.deadline
  if (row.dueOn instanceof Timestamp) return row.dueOn.toDate().toISOString().slice(0, 10)
  return null
}

async function liveDraftVersionLabel(
  caller: Caller,
  draftId: string,
  row: DocumentData,
  labels: LabelCache,
  members: MemberCache
): Promise<import("@/platform/p1/types").Classification | null> {
  const stored = storedLabel(row)
  if (stored === null || typeof row.matterId !== "string" || !isSafeDocId(draftId)) return null
  const version = typeof row.currentVersion === "number" ? row.currentVersion : 1
  const vSnap = await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()
  const vRow = vSnap.data()
  if (!vRow || vRow.firmId !== caller.firmId) return null
  const versionLabel = storedLabel(vRow)
  if (versionLabel === null || !withinClearance(versionLabel, caller.clearanceLevel)) return null
  const artifactLabel = maxClassification(stored, versionLabel)
  return foldMatterItem(caller, row.matterId, artifactLabel, labels, members)
}

export async function loadOutstanding(
  caller: Caller,
  labels: LabelCache,
  members: MemberCache
): Promise<OutstandingPanel> {
  const followUps: OutstandingFollowUp[] = []
  const followSnap = await adminDb()
    .collection("follow_ups")
    .where("firmId", "==", caller.firmId)
    .orderBy("dueOn", "desc")
    .limit(SCAN_CAP)
    .get()
  for (const doc of followSnap.docs) {
    const row = doc.data()
    if (typeof row.status !== "string" || !(OPEN_FOLLOW_UP_STATUSES as readonly string[]).includes(row.status)) continue
    const matterId = row.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await foldMatterItem(caller, matterId, storedLabel(row), labels, members)
    if (!classification) continue
    followUps.push({
      followUpId: doc.id,
      matterId,
      kind: typeof row.kind === "string" ? row.kind : "",
      status: row.status,
      dueOn: dueOnOf(row),
      classification,
    })
  }

  const drafts: OutstandingDraft[] = []
  const draftSnap = await adminDb().collection("drafts").where("firmId", "==", caller.firmId).limit(SCAN_CAP).get()
  for (const doc of draftSnap.docs) {
    const row = doc.data()
    if (row.status !== AWAITING_DRAFT_STATUS) continue
    if (row.locked === true) continue
    const matterId = row.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await liveDraftVersionLabel(caller, doc.id, row, labels, members)
    if (!classification) continue
    drafts.push({
      draftId: doc.id,
      matterId,
      title: typeof row.title === "string" ? row.title : "",
      status: AWAITING_DRAFT_STATUS,
      currentVersion: typeof row.currentVersion === "number" ? row.currentVersion : 1,
      classification,
    })
  }

  const truncated = followSnap.size >= SCAN_CAP || draftSnap.size >= SCAN_CAP || followUps.length > PAGE_LIMIT || drafts.length > PAGE_LIMIT
  return {
    followUps: followUps.slice(0, PAGE_LIMIT),
    drafts: drafts.slice(0, PAGE_LIMIT),
    truncated,
  }
}
