/**
 * Module 12 — Ghost Writer HTTP operations.
 *
 * generateDraft writes a NEW draft version (kind `generate`), never overwrites,
 * never files, never sends. Restricted material above the caller's clearance is
 * never returned and never handed to a provider. When no provider is configured,
 * or the classification is refused by provider policy, a deterministic template
 * is used.
 */

import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore"
import { providerAllowedFor } from "@/platform/p1/providerPolicy"
import type { Classification } from "@/platform/p1/types"
import { callP1 } from "@/functions/src/p1/gateway"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type FirmOperation } from "../../p5/common"
import {
  checkedText,
  classifyForMatter,
  draftView,
  loadDraftForCaller,
  parseDraftId,
  parseVersionNumber,
  requireMatterAction,
  requireStillPermitted,
  sha256Hex,
  stageDraftEvent,
  storeVersion,
  versionId,
  type DraftView,
} from "../drafts"
import { familiesForCourt, familyForDocumentType, getDraftFamily, type DraftFamilyId } from "./families"
import { gateGenerated, markUngrounded } from "./ground"
import { parseCitationPins, parseFactsExtra, parseIdList, loadSources, sourceClassificationCeiling } from "./sources"
import { providerPrompt, renderFallback } from "./templates"
import type { GenerateDraftResult, GenerationMode, GenerationProvenance, GenerationSources } from "./types"
import { GHOST_WRITER_PURPOSE, HUMAN_REVIEW_BANNER } from "./types"

const drafts = () => adminDb().collection("drafts")
const versions = () => adminDb().collection("draft_versions")
const matters = () => adminDb().collection("matters")

const bad = (code: string) => new HttpError(400, code)
const notFound = () => new HttpError(404, "not_found")

function strictest(labels: Classification[]): Classification {
  return labels.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a))
}

/** Strictest of the matter, selected vault rows, and the caller's requested label. Applied before any provider call. */
function generationLabel(
  caller: Caller,
  matter: DocumentData,
  documentTypeId: string,
  sources: GenerationSources,
  requested: Classification | undefined
): Classification {
  if (!isKnownClassification(matter.classification)) throw new HttpError(403, "clearance")
  const ceiling = sourceClassificationCeiling(matter.classification, sources)
  const floor = requested === undefined ? ceiling : strictest([ceiling, requested])
  return classifyForMatter(caller, matter, documentTypeId, floor)
}

function parseFamily(value: unknown): DraftFamilyId {
  if (typeof value !== "string" || value === "") throw bad("invalid_family")
  const family = getDraftFamily(value)
  if (!family) throw bad("invalid_family")
  return family.id
}

function parseBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value === "boolean") return value
  if (value === "true" || value === "1") return true
  if (value === "false" || value === "0") return false
  throw bad("invalid_query")
}

function provenanceView(p: GenerationProvenance): GenerationProvenance {
  return {
    origin: "ai",
    mode: p.mode,
    model: p.model,
    provider: p.provider,
    familyId: p.familyId,
    documentTypeId: p.documentTypeId,
    usageLogId: p.usageLogId,
    inputs: p.inputs,
    sources: p.sources,
    gateStatus: p.gateStatus,
    requiresHumanReview: true,
    generatedAt: p.generatedAt,
  }
}

async function composeBody(
  caller: Caller,
  matterId: string,
  classification: Classification,
  familyId: DraftFamilyId,
  sources: GenerationSources
): Promise<{ title: string; body: string; mode: GenerationMode; model: string | null; provider: string | null; usageLogId: string | null }> {
  const fallback = renderFallback(familyId, sources)
  const policy = providerAllowedFor("ai-gateway", classification)
  // Do not import a P1 transport here (G-0 F34). callP1 refuses when credentials are absent.
  if (!policy.allowed) {
    return { ...fallback, mode: "template", model: null, provider: null, usageLogId: null }
  }
  try {
    const result = await callP1({
      firmId: caller.firmId,
      actorId: caller.uid,
      matterId,
      jobId: null,
      taskType: "committee",
      classification,
      body: providerPrompt(familyId, sources),
      purpose: GHOST_WRITER_PURPOSE,
      partyNames: sources.facts.parties,
    })
    if (result.outcome === "ok" && typeof result.text === "string" && result.text.trim() !== "") {
      return {
        title: fallback.title,
        body: `${HUMAN_REVIEW_BANNER}\n\n${result.text.trim()}\n`,
        mode: "provider",
        model: result.model,
        provider: "ai-gateway",
        usageLogId: result.usageLogId,
      }
    }
  } catch {
    // Provider failure never blocks drafting: the template path is the fallback.
  }
  return { ...fallback, mode: "template", model: null, provider: null, usageLogId: null }
}

export const listSourceMaterialOp: FirmOperation<{
  matterId: string
  families: ReturnType<typeof familiesForCourt>
  facts: { title: string; parties: string[] }
  documents: Array<{ documentId: string; title: string; filename: string; classification: Classification }>
  statutePins: Array<{ pinId: string; sectionId: string; sectionNumber: string; locator: string }>
}> = {
  auth: "firm",
  kind: "general",
  action: "draft.read",
  target: "matters",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    const matterId = data.matterId
    if (!isSafeDocId(matterId)) throw bad("matter_required")
    audit.target = `matters/${matterId}`
    await requireMatterAction(caller, "draft.read", matterId)
    const matter = (await matters().doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    const sources = await loadSources(caller, matter, matterId, {
      includeFacts: true,
      factsExtra: "",
      documentIds: [],
      statutePinIds: [],
      citationPins: [],
      discover: true,
    })
    await audit.allow()
    return {
      matterId,
      families: familiesForCourt(typeof matter.courtId === "string" ? matter.courtId : undefined),
      facts: { title: sources.facts.title, parties: sources.facts.parties },
      documents: sources.vault.map((d) => ({
        documentId: d.documentId,
        title: d.title,
        filename: d.filename,
        classification: d.classification,
      })),
      statutePins: sources.statutePins.map((p) => ({
        pinId: p.pinId,
        sectionId: p.sectionId,
        sectionNumber: p.sectionNumber,
        locator: p.locator,
      })),
    }
  },
}

async function writeNewGeneratedDraft(
  caller: Caller,
  audit: Parameters<FirmOperation<GenerateDraftResult>["run"]>[2],
  input: {
    matterId: string
    familyId: DraftFamilyId
    documentTypeId: string
    classification: Classification | undefined
    title: string
    body: string
    provenance: Omit<GenerationProvenance, "generatedAt" | "gateStatus">
  }
): Promise<GenerateDraftResult> {
  const matterSnap = (await matters().doc(input.matterId).get()).data()
  if (!matterSnap || matterSnap.firmId !== caller.firmId) throw notFound()
  classifyForMatter(caller, matterSnap, input.documentTypeId, input.classification)
  const text = checkedText(input.title, input.body)
  const body = text.body
  const title = text.title
  const gateStatus = await gateGenerated(title, body)
  const draftRef = drafts().doc()
  const draftId = draftRef.id
  audit.target = `drafts/${draftId}`
  const bodySha256 = sha256Hex(body)
  const view = await adminDb().runTransaction(async (tx) => {
    const stamp = Timestamp.now()
    const current = await requireStillPermitted(tx, caller, "draft.create", input.matterId)
    const classification = classifyForMatter(caller, current, input.documentTypeId, input.classification)
    const generatedAt = stamp.toDate().toISOString()
    const provenance: GenerationProvenance = { ...input.provenance, gateStatus, generatedAt, requiresHumanReview: true, origin: "ai" }
    await audit.stage(tx, "allow", "ok")
    const draft = {
      firmId: caller.firmId,
      matterId: input.matterId,
      documentTypeId: input.documentTypeId,
      title,
      classification,
      status: "draft" as const,
      currentVersion: 1,
      currentBodySha256: bodySha256,
      locked: false,
      masterVersion: null,
      gateResult: null,
      origin: "ai",
      requiresHumanReview: true,
      createdBy: caller.uid,
      createdAt: stamp,
      updatedAt: stamp,
    }
    tx.create(draftRef, draft)
    tx.create(versions().doc(versionId(draftId, 1)), {
      firmId: caller.firmId,
      matterId: input.matterId,
      draftId,
      version: 1,
      title,
      body,
      bodySha256,
      classification,
      kind: "generate",
      origin: "ai",
      requiresHumanReview: true,
      provenance: provenanceView(provenance),
      createdBy: caller.uid,
      createdAt: stamp,
    })
    stageDraftEvent(tx, "draft.autosaved", "autosaved", draftId, 1, draft, null)
    tx.create(adminDb().collection("events").doc(`${draftId}_1_generated`), {
      name: "draft.generated",
      firmId: caller.firmId,
      payload: { draftId, matterId: input.matterId, documentTypeId: input.documentTypeId, version: 1, mode: provenance.mode, neverAutoFiled: true },
      classification,
      occurredAt: FieldValue.serverTimestamp(),
      idempotencyKey: `${draftId}:1:generated`,
    })
    return { draft: draftView(draftId, draft), provenance }
  })
  audit.committed()
  return {
    draft: view.draft,
    version: 1,
    body,
    title,
    origin: "ai",
    requiresHumanReview: true,
    neverAutoFiled: true,
    provenance: view.provenance,
    gateStatus,
  }
}

export const generateDraftOp: FirmOperation<GenerateDraftResult> = {
  auth: "firm",
  kind: "general",
  action: "draft.create",
  target: "drafts",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}`
    const includeFacts = parseBool(data.includeFacts, true)
    const factsExtra = parseFactsExtra(data.factsText)
    if (Array.isArray(data.documentIds) && data.documentIds.length > 10) throw bad("too_many_documents")
    const documentIds = parseIdList(data.documentIds, "invalid_document_ids", 10)
    const statutePinIds = parseIdList(data.statutePinIds, "invalid_statute_pin_ids", 20)
    const citationPins = parseCitationPins(data.citationPins)
    const classification = data.classification === undefined ? undefined : isKnownClassification(data.classification) ? data.classification : (() => {
      throw bad("invalid_classification")
    })()

    const draftId = data.draftId === undefined || data.draftId === "" ? null : parseDraftId(data.draftId)
    const matterId = draftId ? null : typeof data.matterId === "string" && data.matterId !== "" ? data.matterId : null
    if (!draftId && !matterId) throw bad("matter_required")

    if (draftId) {
      audit.target = `drafts/${draftId}`
      if (data.baseVersion === undefined) throw bad("base_version_required")
      const loaded = await loadDraftForCaller(caller, draftId, "draft.edit")
      const locked = familyForDocumentType(loaded.draft.documentTypeId as string)
      if (!locked) throw bad("invalid_family")
      if (data.family !== undefined && data.family !== "" && parseFamily(data.family) !== locked.id) {
        throw new HttpError(422, "family_mismatch")
      }
      const familyId = locked.id
      const matterIdOf = loaded.draft.matterId as string
      const matter = (await matters().doc(matterIdOf).get()).data()
      if (!matter || matter.firmId !== caller.firmId) throw notFound()
      const sources = await loadSources(caller, matter, matterIdOf, {
        includeFacts,
        factsExtra,
        documentIds,
        statutePinIds,
        citationPins,
        discover: false,
      })
      const requested = generationLabel(caller, matter, loaded.draft.documentTypeId as string, sources, classification)
      const composed = await composeBody(caller, matterIdOf, requested, familyId, sources)
      const marked = markUngrounded(composed.body, sources)
      const text = checkedText(composed.title, marked.body)
      const gateStatus = await gateGenerated(text.title, text.body)
      const generatedAt = new Date().toISOString()
      const provenance: GenerationProvenance = {
        origin: "ai",
        mode: composed.mode,
        model: composed.model,
        provider: composed.provider,
        familyId,
        documentTypeId: loaded.draft.documentTypeId as string,
        usageLogId: composed.usageLogId,
        inputs: { includeFacts, documentIds, statutePinIds, citationPins },
        sources: {
          factsTitle: sources.facts.title,
          vaultDocumentIds: sources.vault.map((d) => d.documentId),
          statutePinIds: sources.statutePins.map((p) => p.pinId),
          citationPins,
        },
        gateStatus,
        requiresHumanReview: true,
        generatedAt,
      }
      const baseVersion = parseVersionNumber(data.baseVersion)
      const saved = await storeVersion(
        caller,
        audit,
        loaded.ref,
        baseVersion,
        "generate",
        async () => ({ ...text, classification: requested }),
        undefined,
        {
          origin: "ai",
          requiresHumanReview: true,
          provenance: provenanceView(provenance),
        }
      )
      return {
        draft: saved.draft,
        version: saved.draft.currentVersion,
        body: text.body,
        title: text.title,
        origin: "ai",
        requiresHumanReview: true,
        neverAutoFiled: true,
        provenance,
        gateStatus,
      }
    }

    const mid = matterId as string
    audit.target = `matters/${mid}`
    const familyId = parseFamily(data.family)
    const family = getDraftFamily(familyId)!
    await requireMatterAction(caller, "draft.create", mid)
    const matter = (await matters().doc(mid).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    const offered = familiesForCourt(typeof matter.courtId === "string" ? matter.courtId : undefined)
    if (!offered.some((row) => row.id === familyId)) throw new HttpError(422, "court_mismatch")
    const sources = await loadSources(caller, matter, mid, {
      includeFacts,
      factsExtra,
      documentIds,
      statutePinIds,
      citationPins,
      discover: false,
    })
    const requested = generationLabel(caller, matter, family.documentTypeId, sources, classification)
    const composed = await composeBody(caller, mid, requested, familyId, sources)
    const marked = markUngrounded(composed.body, sources)
    return writeNewGeneratedDraft(caller, audit, {
      matterId: mid,
      familyId,
      documentTypeId: family.documentTypeId,
      classification: requested,
      title: composed.title,
      body: marked.body,
      provenance: {
        origin: "ai",
        mode: composed.mode,
        model: composed.model,
        provider: composed.provider,
        familyId,
        documentTypeId: family.documentTypeId,
        usageLogId: composed.usageLogId,
        inputs: { includeFacts, documentIds, statutePinIds, citationPins },
        sources: {
          factsTitle: sources.facts.title,
          vaultDocumentIds: sources.vault.map((d) => d.documentId),
          statutePinIds: sources.statutePins.map((p) => p.pinId),
          citationPins,
        },
        requiresHumanReview: true,
      },
    })
  },
}

export type { DraftView }
