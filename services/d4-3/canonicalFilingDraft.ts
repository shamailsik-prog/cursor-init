/**
 * E2E-API-001: a filing package is created only from a Cloud Functions draft that is
 * approved and locked, whose current body still matches the citation gate (or a recorded
 * override of that run), and whose filing checklist still closes.
 *
 * The Next compose spine writes a draft with no `filingRelease`. That draft is refused.
 * There is one filing path: gateDraft, then approveDraft, then create_package.
 */
import { createHash } from "node:crypto"
import {
  FilingChecklistIncompleteError,
  requireFilingChecklistForRelease,
  type FilingReleaseRecord,
} from "@/platform/d4/filingChecklistGate"
import type { Produced } from "@/platform/d4/checklist"
import { PublicError } from "@/platform/http/publicError"
import { isClassification } from "@/platform/p1/types"
import { timestampToMillis } from "@/platform/persistence/firestoreDbModular"
import { readRuntimeDocument, resolvePersistenceMode } from "@/platform/persistence/runtimeRepositories"
import type { DraftRecord, SpineStore } from "@/platform/spine/store"
import {
  filingReleaseFor,
  rememberFilingRelease,
  type CanonicalFilingGate,
  type CanonicalFilingOverride,
  type CanonicalFilingRelease,
} from "@/platform/d4/canonicalFilingRelease"
import { requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"

export { filingReleaseFor, rememberFilingRelease, clearFilingReleasesForTests } from "@/platform/d4/canonicalFilingRelease"
export type { CanonicalFilingRelease } from "@/platform/d4/canonicalFilingRelease"

export class FilingPrerequisiteError extends PublicError {
  readonly httpStatus: number

  constructor(code: string, message: string, httpStatus: number) {
    super(message, code)
    this.name = "FilingPrerequisiteError"
    this.httpStatus = httpStatus
  }
}

export type CanonicalFilingAssessment = {
  citationStatus: "OK" | "OVERRULED" | "UNVERIFIED"
  temporalAllOk: boolean
}

const NOT_CANONICAL = "filing requires a draft that passed the citation gate and partner approval"
const NOT_APPROVED = "draft is not approved and locked"
const CONTENT_CHANGED = "draft content changed after the citation gate"
const GATE_REQUIRED = "draft has no passing citation gate or recorded override for its current content"

function refuse(code: string, message: string, httpStatus: number): never {
  throw new FilingPrerequisiteError(code, message, httpStatus)
}

function bodyHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex")
}

function citationStatusOf(status: string): "OK" | "OVERRULED" | "UNVERIFIED" {
  if (status === "OK") return "OK"
  if (status === "NOT_ASSESSED" || status === "TEMPORAL_UNAVAILABLE" || status === "UNVERIFIED") return "UNVERIFIED"
  return "OVERRULED"
}

function producedFromChecklist(checklist: FilingReleaseRecord): Produced {
  return {
    manualTicks: checklist.ticks.map((tick) => ({
      itemId: tick.itemId,
      by: tick.by,
      at: tick.at,
      ...(tick.notApplicable === true ? { notApplicable: true as const } : {}),
    })),
  }
}

/**
 * Fail closed on the release the loader (or a test fixture that copies a real release) attached.
 * The body and title are the normalised text `createFilingPackage` is about to pin.
 */
export function assessCanonicalFilingRelease(
  release: CanonicalFilingRelease,
  normalisedBody: string,
  normalisedTitle: string
): CanonicalFilingAssessment {
  const versionOk =
    Number.isSafeInteger(release.currentVersion) &&
    release.currentVersion >= 1 &&
    release.approvedVersion === release.currentVersion
  if (release.status !== "approved" || release.locked !== true || !versionOk || release.approvedBy.trim() === "") {
    refuse("draft_not_approved", NOT_APPROVED, 409)
  }

  const releasedTitle = requireSupportedDraftTitle(release.title)
  if (releasedTitle !== normalisedTitle) refuse("draft_content_changed", CONTENT_CHANGED, 409)

  const hash = bodyHash(normalisedBody)
  if (hash !== release.currentBodySha256) refuse("draft_content_changed", CONTENT_CHANGED, 409)

  const gate = release.gate
  if (!gate || gate.version !== release.currentVersion || gate.resultId.trim() === "") {
    refuse("citation_gate_required", GATE_REQUIRED, 422)
  }
  if (gate.bodySha256 !== hash) refuse("draft_content_changed", CONTENT_CHANGED, 409)

  if (gate.status !== "OK") {
    const override = release.override
    const covers =
      override !== null &&
      override.version === release.currentVersion &&
      override.bodySha256 === hash &&
      override.resultId.trim() !== "" &&
      (override.resultId === gate.resultId || gate.overridden === true)
    if (!covers) {
      if (override && override.bodySha256 !== hash) refuse("draft_content_changed", CONTENT_CHANGED, 409)
      refuse("citation_gate_required", GATE_REQUIRED, 422)
    }
  }

  const checklist = release.filingChecklist
  if (!checklist || checklist.ready !== true || checklist.documentTypeId !== release.documentTypeId) {
    throw new FilingChecklistIncompleteError("filing_checklist_incomplete", [])
  }
  requireFilingChecklistForRelease(release.documentTypeId, producedFromChecklist(checklist))

  return {
    citationStatus: citationStatusOf(gate.status),
    temporalAllOk: gate.temporalAllOk === true,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function versionNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null
}

function temporalAllOk(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  return raw.every((row) => isRecord(row) && row.status === "OK")
}

function gateOf(raw: Record<string, unknown> | null, version: number, overridden: boolean): CanonicalFilingGate | null {
  if (!raw) return null
  if (raw.version !== version) return null
  if (typeof raw.bodySha256 !== "string" || typeof raw.status !== "string" || typeof raw.resultId !== "string") return null
  if (raw.resultId.trim() === "") return null
  return {
    version,
    bodySha256: raw.bodySha256,
    status: raw.status,
    resultId: raw.resultId,
    overridden,
    temporalAllOk: temporalAllOk(raw.temporal),
  }
}

function overrideOf(raw: Record<string, unknown> | null, version: number): CanonicalFilingOverride | null {
  if (!raw) return null
  if (raw.version !== version) return null
  if (typeof raw.bodySha256 !== "string" || typeof raw.resultId !== "string" || raw.resultId.trim() === "") return null
  return { version, bodySha256: raw.bodySha256, resultId: raw.resultId }
}

function checklistOf(raw: unknown, documentTypeId: string): FilingReleaseRecord | null {
  if (!isRecord(raw)) return null
  if (raw.ready !== true || raw.documentTypeId !== documentTypeId) return null
  if (raw.reason !== null && raw.reason !== "no_filing_profile") return null
  if (!Array.isArray(raw.missingMandatory) || raw.missingMandatory.length !== 0) return null
  if (!Array.isArray(raw.ticks)) return null
  const ticks = []
  for (const tick of raw.ticks) {
    if (!isRecord(tick)) return null
    if (typeof tick.itemId !== "string" || typeof tick.by !== "string" || typeof tick.at !== "string") return null
    ticks.push({
      itemId: tick.itemId,
      by: tick.by,
      at: tick.at,
      ...(tick.notApplicable === true ? { notApplicable: true as const } : {}),
    })
  }
  return {
    documentTypeId,
    ready: true,
    reason: raw.reason,
    missingMandatory: [],
    ticks,
  }
}

function sameFirm(raw: Record<string, unknown> | null, firmId: string): Record<string, unknown> | null {
  if (!raw || raw.firmId !== firmId) return null
  return raw
}

function projectFunctionsDraft(draftId: string, data: Record<string, unknown>, version: Record<string, unknown> | null, gate: Record<string, unknown> | null, override: Record<string, unknown> | null): { draft: DraftRecord; release: CanonicalFilingRelease } | null {
  const documentTypeId = data.documentTypeId
  const currentVersion = versionNumber(data.currentVersion)
  const currentBodySha256 = data.currentBodySha256
  const matterId = data.matterId
  const firmId = data.firmId
  if (typeof documentTypeId !== "string" || currentVersion === null || typeof currentBodySha256 !== "string") return null
  if (typeof matterId !== "string" || typeof firmId !== "string") return null
  if (!isClassification(data.classification)) return null
  const summary = isRecord(data.gateResult) ? data.gateResult : null
  const overridden = summary?.overridden === true
  const title = version && typeof version.title === "string" ? version.title : typeof data.title === "string" ? data.title : ""
  const body = version && typeof version.body === "string" ? version.body : ""
  const createdAt = timestampToMillis(data.createdAt) ?? Date.now()
  const release: CanonicalFilingRelease = {
    status: data.status === "approved" ? "approved" : "draft",
    locked: data.locked === true,
    currentVersion,
    approvedVersion: versionNumber(data.approvedVersion),
    approvedBy: typeof data.approvedBy === "string" ? data.approvedBy : "",
    currentBodySha256,
    title,
    documentTypeId,
    gate: gateOf(gate, currentVersion, overridden),
    override: overrideOf(override, currentVersion),
    filingChecklist: checklistOf(data.filingChecklist, documentTypeId),
  }
  return {
    release,
    draft: {
      id: draftId,
      firmId,
      matterId,
      templateId: documentTypeId,
      title: typeof data.title === "string" ? data.title : title,
      body,
      classification: data.classification,
      createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
      createdAt,
      status: "draft",
      locked: data.locked === true,
    },
  }
}

function projectNextDraft(draftId: string, data: Record<string, unknown>): DraftRecord | null {
  if (typeof data.body !== "string" || typeof data.templateId !== "string") return null
  if (typeof data.matterId !== "string" || typeof data.firmId !== "string") return null
  if (!isClassification(data.classification)) return null
  return {
    id: draftId,
    firmId: data.firmId,
    matterId: data.matterId,
    templateId: data.templateId,
    title: typeof data.title === "string" ? data.title : "",
    body: data.body,
    classification: data.classification,
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdAt: timestampToMillis(data.createdAt) ?? Date.now(),
    status: "draft",
    locked: data.locked === true,
  }
}

/**
 * When the draft is not already in the process store, load it from Firestore and project it.
 * A Functions draft carries the gate, override and checklist. A Next-shaped row is projected
 * without that proof, so package creation refuses it. A missing or other-firm row is left
 * absent (`unknown draft`), which does not say whether it exists.
 */
export async function prepareFilingDraft(store: SpineStore, draftId: string, firmId: string): Promise<void> {
  if (store.drafts.has(draftId)) return
  if (resolvePersistenceMode() !== "firestore") return
  const data = await readRuntimeDocument("drafts", draftId)
  if (!data || data.firmId !== firmId) return
  const functionsShaped =
    typeof data.documentTypeId === "string" &&
    typeof data.currentVersion === "number" &&
    typeof data.currentBodySha256 === "string"
  if (!functionsShaped) {
    const next = projectNextDraft(draftId, data)
    if (next) store.drafts.set(draftId, next)
    return
  }
  const versionNo = versionNumber(data.currentVersion)
  const versionId = versionNo === null ? "" : `${draftId}_${versionNo}`
  const [version, gate, override] = versionId
    ? await Promise.all([
        readRuntimeDocument("draft_versions", versionId),
        readRuntimeDocument("draft_gate_results", versionId),
        readRuntimeDocument("draft_gate_overrides", versionId),
      ])
    : [null, null, null]
  const projected = projectFunctionsDraft(
    draftId,
    data,
    sameFirm(version, firmId),
    sameFirm(gate, firmId),
    sameFirm(override, firmId)
  )
  if (!projected) return
  store.drafts.set(draftId, projected.draft)
  rememberFilingRelease(draftId, projected.release)
}

export function canonicalFilingRefusal(draftId: string): FilingPrerequisiteError | null {
  if (!filingReleaseFor(draftId)) {
    return new FilingPrerequisiteError("draft_not_canonical", NOT_CANONICAL, 422)
  }
  return null
}
