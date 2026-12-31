/**
 * Module 15 — Style Learner HTTP operations (spec §15).
 */
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { loadDraftForCaller, versionId } from "../drafts"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import {
  badRequest,
  loadProfileRow,
  notFound,
  parsePartnerUserId,
  parseScope,
  profileRef,
  requireDoctypeRead,
  requirePartnerScopeOwner,
  requireProfileEditor,
  requireTemplateManage,
  withinClearance,
} from "./access"
import { extractStyleFeatures, mergeStyleFeatures } from "./extract"
import { styleProfileDocId } from "./ids"
import { refineProfileFeatures } from "./refine"
import type { DraftStyleFeedbackView, StyleFeatureBundle, StyleProfileStatus, StyleProfileView } from "./types"
import { parseClosingSlot, parseOpeningSlot } from "./vocabulary"

const PROFILES = () => adminDb().collection("firm_style_profiles")
const FEEDBACK = () => adminDb().collection("firm_style_feedback")

const MAX_DRAFTS = 20
const FREE_TEXT_KEYS = ["note", "tags", "preferOpening", "preferClosing"] as const

function maxClassification(...labels: Classification[]): Classification {
  let best: Classification = "public"
  for (const label of labels) {
    if (isKnownClassification(label) && rankOf(label) > rankOf(best)) best = label
  }
  return best
}

function neverLower(prior: Classification | null, next: Classification): Classification {
  if (prior === null) return next
  return rankOf(prior) >= rankOf(next) ? prior : next
}

const iso = (value: unknown): string | null => (value instanceof Timestamp ? value.toDate().toISOString() : null)

function profileView(profileId: string, row: DocumentData): StyleProfileView {
  return {
    profileId,
    firmId: row.firmId,
    scope: row.scope === "partner" ? "partner" : "firm",
    partnerUserId: typeof row.partnerUserId === "string" ? row.partnerUserId : null,
    classification: row.classification,
    status: row.status === "approved" ? "approved" : "draft",
    version: typeof row.version === "number" ? row.version : 1,
    sourceDraftCount: typeof row.sourceDraftCount === "number" ? row.sourceDraftCount : 0,
    features: row.features as StyleFeatureBundle,
    partnerRating: typeof row.partnerRating === "number" ? row.partnerRating : null,
    approvedBy: typeof row.approvedBy === "string" ? row.approvedBy : null,
    approvedAt: iso(row.approvedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

function parseDraftIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DRAFTS) throw badRequest("invalid_draft_ids")
  const out: string[] = []
  for (const id of value) {
    if (!isSafeDocId(id)) throw badRequest("invalid_draft_ids")
    out.push(id)
  }
  return [...new Set(out)]
}

function parseRating(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1 || n > 5) throw badRequest("invalid_rating")
  return n
}

function rejectFreeTextFields(data: Data): void {
  for (const key of FREE_TEXT_KEYS) {
    const value = data[key]
    if (value !== undefined && value !== null && value !== "") throw badRequest("free_text_not_allowed")
  }
}

function parseBool(value: unknown): boolean {
  return value === true || value === "true"
}

async function approvedDraftBody(
  caller: Caller,
  draftId: string
): Promise<{ classification: Classification; features: StyleFeatureBundle; matterId: string }> {
  const { draft } = await loadDraftForCaller(caller, draftId, "draft.read")
  if (draft.status !== "approved") throw badRequest("draft_not_approved")
  const version = typeof draft.approvedVersion === "number" ? draft.approvedVersion : draft.currentVersion
  if (typeof version !== "number" || version < 1) throw notFound()
  if (!isKnownClassification(draft.classification)) throw notFound()
  const ver = (await adminDb().collection("draft_versions").doc(versionId(draftId, version)).get()).data()
  if (!ver || ver.firmId !== caller.firmId || typeof ver.body !== "string") throw notFound()
  return { classification: draft.classification, features: extractStyleFeatures(ver.body), matterId: draft.matterId as string }
}

async function requireIngestAuthority(caller: Caller, scope: "firm" | "partner", partnerUserId: string | null): Promise<void> {
  if (scope === "firm") {
    await requireTemplateManage(caller)
    return
  }
  if (caller.role !== "partner") throw notFound()
  if (partnerUserId !== caller.uid) throw notFound()
}

function resetApprovalFields(): { status: StyleProfileStatus; approvedBy: null; approvedAt: null } {
  return { status: "draft", approvedBy: null, approvedAt: null }
}

export const ingestStyleCorpusOp: FirmOperation<StyleProfileView> = {
  auth: "firm",
  kind: "general",
  action: "doctype.read",
  target: "firm_style_profiles",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    await requireDoctypeRead(caller)
    const scope = parseScope(data.scope ?? "firm")
    const partnerUserId = parsePartnerUserId(scope, data.partnerUserId ?? (scope === "partner" ? caller.uid : null), caller)
    await requireIngestAuthority(caller, scope, partnerUserId)
    const draftIds = parseDraftIds(data.draftIds)
    const profileId = styleProfileDocId(caller.firmId, scope, partnerUserId)
    audit.target = `firm_style_profiles/${profileId}`

    const bundles: StyleFeatureBundle[] = []
    const matterIds = new Set<string>()
    let label: Classification = "public"
    for (const draftId of draftIds) {
      const row = await approvedDraftBody(caller, draftId)
      bundles.push(row.features)
      matterIds.add(row.matterId)
      label = maxClassification(label, row.classification)
    }
    const features = mergeStyleFeatures(bundles)

    await adminDb().runTransaction(async (tx) => {
      const ref = profileRef(caller.firmId, scope, partnerUserId)
      const priorSnap = await tx.get(ref)
      const prior = priorSnap.data()
      if (prior && prior.firmId !== caller.firmId) throw notFound()
      const priorClass = prior && isKnownClassification(prior.classification) ? (prior.classification as Classification) : null
      const classification = neverLower(priorClass, label)
      if (prior && !withinClearance(prior.classification, caller.clearanceLevel)) throw notFound()
      audit.classification = classification
      await audit.stage(tx, "allow", "ok")

      const version = (typeof prior?.version === "number" ? prior.version : 0) + 1
      const approvalReset = resetApprovalFields()
      const row = {
        firmId: caller.firmId,
        scope,
        partnerUserId,
        classification,
        ...approvalReset,
        version,
        sourceDraftCount: draftIds.length,
        features,
        partnerRating: typeof prior?.partnerRating === "number" ? prior.partnerRating : null,
        createdAt: prior?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        ingestedBy: caller.uid,
      }
      tx.set(ref, row, { merge: false })
    })
    const stored = (await profileRef(caller.firmId, scope, partnerUserId).get()).data()
    if (!stored) throw notFound()
    audit.committed()
    return { ...profileView(profileId, stored), matterIds: [...matterIds] }
  },
}

export const getStyleProfileOp: FirmOperation<StyleProfileView> = {
  auth: "firm",
  kind: "general",
  action: "doctype.read",
  target: "firm_style_profiles",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    await requireDoctypeRead(caller)
    const scope = parseScope(data.scope ?? "firm")
    const partnerUserId = parsePartnerUserId(scope, data.partnerUserId ?? (scope === "partner" ? caller.uid : null), caller)
    requirePartnerScopeOwner(caller, scope, partnerUserId)
    const profileId = styleProfileDocId(caller.firmId, scope, partnerUserId)
    audit.target = `firm_style_profiles/${profileId}`
    const { row } = await loadProfileRow(caller, profileId)
    audit.classification = row.classification
    await audit.allow()
    return profileView(profileId, row)
  },
}

function feedbackView(id: string, row: DocumentData): DraftStyleFeedbackView {
  return {
    feedbackId: id,
    draftId: row.draftId,
    matterId: row.matterId,
    profileId: row.profileId,
    rating: typeof row.rating === "number" ? row.rating : null,
    preferOpeningSlot: row.preferOpeningSlot ?? null,
    preferClosingSlot: row.preferClosingSlot ?? null,
    classification: row.classification,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  }
}

export const recordDraftFeedbackOp: FirmOperation<{ feedback: DraftStyleFeedbackView; profile: StyleProfileView }> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "firm_style_feedback",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    rejectFreeTextFields(data)
    const draftId = typeof data.draftId === "string" && isSafeDocId(data.draftId) ? data.draftId : null
    if (!draftId) throw badRequest("invalid_draft_id")
    const profileId =
      typeof data.profileId === "string" && isSafeDocId(data.profileId) ? data.profileId : null
    if (!profileId) throw badRequest("invalid_profile_id")
    const { draft } = await loadDraftForCaller(caller, draftId, "draft.read")
    if (!isKnownClassification(draft.classification)) throw notFound()
    const matterId = draft.matterId as string

    const approveProfile = parseBool(data.approveProfile)
    if (approveProfile) await requireTemplateManage(caller)

    const rating = parseRating(data.rating)
    const preferOpeningSlot = parseOpeningSlot(data.preferOpeningSlot)
    if (data.preferOpeningSlot !== undefined && data.preferOpeningSlot !== null && data.preferOpeningSlot !== "" && !preferOpeningSlot) {
      throw badRequest("invalid_opening_slot")
    }
    const preferClosingSlot = parseClosingSlot(data.preferClosingSlot)
    if (data.preferClosingSlot !== undefined && data.preferClosingSlot !== null && data.preferClosingSlot !== "" && !preferClosingSlot) {
      throw badRequest("invalid_closing_slot")
    }

    const feedbackId = `${profileId}_${draftId}_${caller.uid}`
    audit.target = `firm_style_feedback/${feedbackId}`

    const out = await adminDb().runTransaction(async (tx) => {
      const profileSnap = await tx.get(PROFILES().doc(profileId))
      const profileRow = profileSnap.data()
      if (!profileRow || profileRow.firmId !== caller.firmId) throw notFound()
      if (!isKnownClassification(profileRow.classification)) throw notFound()
      if (!withinClearance(profileRow.classification, caller.clearanceLevel)) throw notFound()
      await requireProfileEditor(caller, profileRow)

      const classification = maxClassification(profileRow.classification, draft.classification)
      audit.classification = classification
      await audit.stage(tx, "allow", "ok")

      const feedbackRef = FEEDBACK().doc(feedbackId)
      const feedbackDoc = {
        firmId: caller.firmId,
        draftId,
        matterId,
        profileId,
        rating,
        preferOpeningSlot,
        preferClosingSlot,
        classification,
        createdBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        approveProfile,
      }
      tx.set(feedbackRef, feedbackDoc, { merge: true })

      const priorFeatures = profileRow.features as StyleFeatureBundle
      const features = refineProfileFeatures(priorFeatures, { preferOpeningSlot, preferClosingSlot, rating })
      const nextVersion = (typeof profileRow.version === "number" ? profileRow.version : 1) + 1
      const approvalReset = approveProfile
        ? { status: "approved" as StyleProfileStatus, approvedBy: caller.uid, approvedAt: FieldValue.serverTimestamp() }
        : resetApprovalFields()
      const nextRow = {
        ...profileRow,
        classification: neverLower(profileRow.classification, classification),
        features,
        version: nextVersion,
        status: approvalReset.status,
        partnerRating: rating ?? profileRow.partnerRating ?? null,
        approvedBy: approvalReset.approvedBy,
        approvedAt: approvalReset.approvedAt,
        updatedAt: FieldValue.serverTimestamp(),
      }
      tx.set(profileSnap.ref, nextRow, { merge: true })

      return {
        feedback: feedbackView(feedbackId, { ...feedbackDoc, classification }),
        profile: profileView(profileId, nextRow),
      }
    })
    audit.committed()
    return { matterId, classification: out.profile.classification, ...out }
  },
}