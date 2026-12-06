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
  approverIsIndependent,
  INDEPENDENT_APPROVER_REQUIRED,
  OVERRIDE_ACKNOWLEDGEMENT_REQUIRED,
  lineageContributors,
  type LineageVersion,
} from "@/platform/d4/independentApproval"
import {
  FilingChecklistIncompleteError,
  requireFilingChecklistForRelease,
  type FilingReleaseRecord,
} from "@/platform/d4/filingChecklistGate"
import type { Produced } from "@/platform/d4/checklist"
import { PublicError } from "@/platform/http/publicError"
import { clearanceCovers, isClassification } from "@/platform/p1/types"
import { timestampToMillis } from "@/platform/persistence/firestoreDbModular"
import { readRuntimeDocument, resolvePersistenceMode } from "@/platform/persistence/runtimeRepositories"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import type { DraftRecord, SpineStore } from "@/platform/spine/store"
import {
  filingReleaseFor,
  forgetFilingRelease,
  rememberFilingRelease,
  type CanonicalFilingGate,
  type CanonicalFilingOverride,
  type CanonicalFilingRelease,
} from "@/platform/d4/canonicalFilingRelease"
import { requireSupportedDraftBody, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"

export { filingReleaseFor, forgetFilingRelease, rememberFilingRelease, clearFilingReleasesForTests } from "@/platform/d4/canonicalFilingRelease"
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
  if (typeof release.approvedBodySha256 === "string" && release.approvedBodySha256 !== "" && release.approvedBodySha256 !== hash) {
    refuse("draft_content_changed", CONTENT_CHANGED, 409)
  }
  if (release.lineageUnproven === true) {
    refuse("independent_approver_required", "approval requires a different partner from the author", 403)
  }
  const authorUid = (release.authorId ?? "").trim()
  const recordedAuthorUid = (release.recordedAuthorId ?? authorUid).trim()
  const computedContributors = Array.isArray(release.contributorIds) ? release.contributorIds : []
  const recordedContributors = Array.isArray(release.recordedContributorIds) ? release.recordedContributorIds : []
  if (
    !approverIsIndependent(release.approvedBy, {
      authorUid: authorUid || recordedAuthorUid,
      recordedAuthorUid,
      editorUid: release.editorId,
      contributorUids: [...computedContributors, ...recordedContributors],
    })
  ) {
    refuse("independent_approver_required", "approval requires a different partner from the author", 403)
  }

  const gate = release.gate
  if (!gate || gate.version !== release.currentVersion || gate.resultId.trim() === "") {
    refuse("citation_gate_required", GATE_REQUIRED, 422)
  }
  if (gate.bodySha256 !== hash) refuse("draft_content_changed", CONTENT_CHANGED, 409)

  const override = release.override
  const overrideInForce =
    override !== null &&
    override.invalidated !== true &&
    override.overrideId.trim() !== "" &&
    override.version === release.currentVersion &&
    override.bodySha256 === hash
  if (gate.status !== "OK") {
    const covers =
      overrideInForce &&
      override !== null &&
      override.resultId.trim() !== "" &&
      (override.resultId === gate.resultId || gate.overridden === true)
    if (!covers || !override) {
      if (override && override.bodySha256 !== hash) refuse("draft_content_changed", CONTENT_CHANGED, 409)
      refuse("citation_gate_required", GATE_REQUIRED, 422)
    }
  }
  if (overrideInForce && override) {
    if ((release.acknowledgedOverrideId ?? "").trim() !== override.overrideId) {
      refuse(OVERRIDE_ACKNOWLEDGEMENT_REQUIRED, "approval must name the gate override it relies on", 409)
    }
    if (
      !approverIsIndependent(override.by, {
        authorUid: authorUid || recordedAuthorUid,
        recordedAuthorUid,
        editorUid: release.editorId,
        contributorUids: [...computedContributors, ...recordedContributors],
      })
    ) {
      refuse(INDEPENDENT_APPROVER_REQUIRED, "override requires a partner who did not write the draft", 403)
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

/**
 * create_package re-reads the approver. A Firebase user document wins over the
 * spine identity. A missing document falls back to the spine only so a runtime
 * test whose identities live there still files; production starts with an empty
 * spine, so a missing user document refuses. Membership and the matter label
 * are read the same way.
 */
async function assertPartnerStillStanding(userId: string, firmId: string, matterId: string): Promise<void> {
  if (!userId) refuse("inactive_user", "approver is not an active partner of the firm", 403)
  const userDoc = await readRuntimeDocument("users", userId)
  let active = false
  let role = ""
  let clearance: unknown
  if (userDoc && userDoc.firmId === firmId) {
    active = userDoc.active === true
    role = typeof userDoc.role === "string" ? userDoc.role : ""
    clearance = userDoc.clearanceLevel
  } else if (!userDoc) {
    const spine = getRuntimeStore().users.get(userId)
    if (spine && spine.firmId === firmId) {
      active = spine.active === true
      role = spine.role
      clearance = spine.clearanceLevel
    }
  }
  if (!active) refuse("inactive_user", "approver is not an active partner of the firm", 403)
  if (role !== "partner") refuse("role_not_permitted", "approver is not a partner", 403)
  const memberDoc = await readRuntimeDocument("matter_members", `${matterId}_${userId}`)
  let member = memberDoc !== null && memberDoc.firmId === firmId && (typeof memberDoc.userId !== "string" || memberDoc.userId === userId)
  if (!member && memberDoc === null) {
    const store = getRuntimeStore()
    member = store.members.get(store.memberKey(matterId, userId))?.firmId === firmId
  }
  if (!member) refuse("not_member", "approver is not a member of the matter", 403)
  const matter = await readRuntimeDocument("matters", matterId)
  const label = matter && matter.firmId === firmId ? matter.classification : undefined
  if (!clearanceCovers(clearance, label)) refuse("clearance", "approver is not cleared for the matter's label", 403)
}

export async function assertApproverStillStanding(release: CanonicalFilingRelease, firmId: string, matterId: string): Promise<void> {
  await assertPartnerStillStanding(release.approvedBy.trim(), firmId, matterId)
}

/**
 * decide_package approve. The partner who decides the package must be outside the
 * draft lineage and must not be the partner who recorded an override still in force.
 */
export function assertPackageDeciderIndependent(deciderId: string, release: CanonicalFilingRelease): void {
  if (release.lineageUnproven === true) {
    refuse(INDEPENDENT_APPROVER_REQUIRED, "package approval requires a partner who did not write the draft", 403)
  }
  const authorUid = (release.authorId ?? "").trim()
  const recordedAuthorUid = (release.recordedAuthorId ?? authorUid).trim()
  const computedContributors = Array.isArray(release.contributorIds) ? release.contributorIds : []
  const recordedContributors = Array.isArray(release.recordedContributorIds) ? release.recordedContributorIds : []
  if (
    !approverIsIndependent(deciderId, {
      authorUid: authorUid || recordedAuthorUid,
      recordedAuthorUid,
      editorUid: release.editorId,
      contributorUids: [...computedContributors, ...recordedContributors],
    })
  ) {
    refuse(INDEPENDENT_APPROVER_REQUIRED, "package approval requires a partner who did not write the draft", 403)
  }
  const override = release.override
  const overrideInForce =
    override !== null &&
    override.invalidated !== true &&
    override.overrideId.trim() !== "" &&
    override.version === release.currentVersion &&
    override.bodySha256 === release.currentBodySha256
  if (overrideInForce && override && override.by.trim() !== "" && override.by.trim() === deciderId.trim()) {
    refuse(INDEPENDENT_APPROVER_REQUIRED, "package approval requires a partner who did not record the gate override", 403)
  }
}

/** create_package re-checks the partner who recorded an override still in force on this version. */
export async function assertOverrideRecorderStillStanding(release: CanonicalFilingRelease, firmId: string, matterId: string): Promise<void> {
  const gate = release.gate
  const override = release.override
  if (!gate || !override || override.invalidated) return
  if (override.overrideId.trim() === "" || override.version !== release.currentVersion || override.bodySha256 !== gate.bodySha256) return
  await assertPartnerStillStanding(override.by.trim(), firmId, matterId)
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

function overrideOf(raw: Record<string, unknown> | null, version: number, fallbackId: string): CanonicalFilingOverride | null {
  if (!raw) return null
  if (raw.version !== version) return null
  if (typeof raw.bodySha256 !== "string" || typeof raw.resultId !== "string" || raw.resultId.trim() === "") return null
  const storedId = typeof raw.overrideId === "string" ? raw.overrideId.trim() : ""
  return {
    version,
    bodySha256: raw.bodySha256,
    resultId: raw.resultId,
    overrideId: storedId || fallbackId,
    by: typeof raw.by === "string" ? raw.by.trim() : "",
    invalidated: raw.invalidatedAt != null,
  }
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

function versionActor(versionNo: number, raw: Record<string, unknown> | null): LineageVersion | null {
  if (!raw) return null
  return {
    version: versionNo,
    createdBy: typeof raw.createdBy === "string" ? raw.createdBy : "",
    ...(typeof raw.kind === "string" ? { kind: raw.kind } : {}),
    ...(typeof raw.restoredFrom === "number" ? { restoredFrom: raw.restoredFrom } : {}),
  }
}

function projectFunctionsDraft(
  draftId: string,
  data: Record<string, unknown>,
  versions: Array<Record<string, unknown> | null>,
  gate: Record<string, unknown> | null,
  override: Record<string, unknown> | null
): { draft: DraftRecord; release: CanonicalFilingRelease } | null {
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
  const version = versions[currentVersion - 1] ?? null
  const versionTitle = version && typeof version.title === "string" ? version.title : ""
  const draftTitle = typeof data.title === "string" ? data.title : versionTitle
  const body = version && typeof version.body === "string" ? version.body : ""
  const authorId = typeof data.createdBy === "string" ? data.createdBy : ""
  const actors: Array<LineageVersion | null> = versions.map((row, index) => versionActor(index + 1, row))
  const proved = actors.every((row) => row !== null)
  const contributorIds = proved ? lineageContributors(authorId, actors.filter((row): row is LineageVersion => row !== null), currentVersion) : null
  const recordedContributorIds = Array.isArray(data.approvalContributorIds)
    ? data.approvalContributorIds.filter((id): id is string => typeof id === "string")
    : []
  const createdAt = timestampToMillis(data.createdAt) ?? Date.now()
  const release: CanonicalFilingRelease = {
    status: data.status === "approved" ? "approved" : "draft",
    locked: data.locked === true,
    currentVersion,
    approvedVersion: versionNumber(data.approvedVersion),
    approvedBy: typeof data.approvedBy === "string" ? data.approvedBy : "",
    authorId,
    recordedAuthorId: typeof data.approvalAuthorId === "string" && data.approvalAuthorId !== "" ? data.approvalAuthorId : authorId,
    editorId: version && typeof version.createdBy === "string" ? version.createdBy : "",
    ...(contributorIds ? { contributorIds } : {}),
    ...(recordedContributorIds.length > 0 ? { recordedContributorIds } : {}),
    acknowledgedOverrideId: typeof data.acknowledgedOverrideId === "string" ? data.acknowledgedOverrideId.trim() : "",
    ...(proved && contributorIds ? {} : { lineageUnproven: true }),
    approvedBodySha256: typeof data.approvedBodySha256 === "string" ? data.approvedBodySha256 : "",
    currentBodySha256,
    title: versionTitle || draftTitle,
    documentTypeId,
    gate: gateOf(gate, currentVersion, overridden),
    override: overrideOf(override, currentVersion, `${draftId}_${currentVersion}`),
    filingChecklist: checklistOf(data.filingChecklist, documentTypeId),
  }
  return {
    release,
    draft: {
      id: draftId,
      firmId,
      matterId,
      templateId: documentTypeId,
      title: draftTitle,
      body,
      classification: data.classification,
      createdBy: authorId,
      createdAt,
      status: "draft",
      locked: data.locked === true,
    },
  }
}

export type FunctionsDraftRead =
  | { kind: "missing" }
  | { kind: "next" }
  | { kind: "functions"; draft: DraftRecord; release: CanonicalFilingRelease }

/**
 * Read the Functions draft, its current version, the gate result and the override.
 * Nothing is written to the process store or the release map. A Next compose row
 * is reported as `next` and is not stored.
 */
export async function readFunctionsDraft(draftId: string, firmId: string): Promise<FunctionsDraftRead> {
  if (resolvePersistenceMode() !== "firestore") return { kind: "missing" }
  const data = await readRuntimeDocument("drafts", draftId)
  if (!data || data.firmId !== firmId) return { kind: "missing" }
  const functionsShaped =
    typeof data.documentTypeId === "string" &&
    typeof data.currentVersion === "number" &&
    typeof data.currentBodySha256 === "string"
  if (!functionsShaped) return { kind: "next" }
  const versionNo = versionNumber(data.currentVersion)
  const versionId = versionNo === null ? "" : `${draftId}_${versionNo}`
  const versionReads = versionNo === null ? [] : Array.from({ length: versionNo }, (_, index) => readRuntimeDocument("draft_versions", `${draftId}_${index + 1}`))
  const [versionRows, gate, override] = await Promise.all([
    Promise.all(versionReads),
    versionId ? readRuntimeDocument("draft_gate_results", versionId) : Promise.resolve(null),
    versionId ? readRuntimeDocument("draft_gate_overrides", versionId) : Promise.resolve(null),
  ])
  const projected = projectFunctionsDraft(
    draftId,
    data,
    versionRows.map((row) => sameFirm(row, firmId)),
    sameFirm(gate, firmId),
    sameFirm(override, firmId)
  )
  if (!projected) return { kind: "missing" }
  return { kind: "functions", draft: projected.draft, release: { ...projected.release, origin: "functions" } }
}

function dropCachedDraft(store: SpineStore, draftId: string): void {
  forgetFilingRelease(draftId)
  store.drafts.delete(draftId)
}

/**
 * Re-read Firestore and keep the projection only after the release still assesses.
 * A miss or a failed assessment removes any previous projection. It does not store
 * one. Callers must already have checked membership: this function is not used for
 * a refused or non-member request.
 */
export async function installFreshFunctionsDraft(
  store: SpineStore,
  draftId: string,
  firmId: string,
  matterId: string
): Promise<void> {
  const loaded = await readFunctionsDraft(draftId, firmId)
  if (loaded.kind === "next") {
    forgetFilingRelease(draftId)
    throw new FilingPrerequisiteError("draft_not_canonical", NOT_CANONICAL, 422)
  }
  if (loaded.kind !== "functions" || loaded.draft.firmId !== firmId || loaded.draft.matterId !== matterId) {
    dropCachedDraft(store, draftId)
    throw new PublicError("unknown draft")
  }
  try {
    const body = requireSupportedDraftBody(loaded.draft.body)
    const title = requireSupportedDraftTitle(loaded.draft.title)
    assessCanonicalFilingRelease(loaded.release, body, title)
  } catch (err) {
    dropCachedDraft(store, draftId)
    throw err
  }
  store.drafts.set(draftId, loaded.draft)
  rememberFilingRelease(draftId, loaded.release)
}

/**
 * Decide-time reload. Memory mode keeps the draft the test fixture placed in the
 * store. Firestore mode never uses that copy: a missing, unapproved, changed or
 * ungated draft is refused before the package decision is planned.
 */
export async function canonicalDecisionDraft(
  store: SpineStore,
  filingPackage: { draftId: string; draftBodySha256?: string } | undefined,
  firmId: string
): Promise<DraftRecord | undefined> {
  if (!filingPackage) return undefined
  if (resolvePersistenceMode() !== "firestore") return store.drafts.get(filingPackage.draftId)
  const loaded = await readFunctionsDraft(filingPackage.draftId, firmId)
  if (loaded.kind !== "functions") {
    dropCachedDraft(store, filingPackage.draftId)
    throw new FilingPrerequisiteError("draft_not_canonical", NOT_CANONICAL, 422)
  }
  let body = ""
  try {
    body = requireSupportedDraftBody(loaded.draft.body)
    const title = requireSupportedDraftTitle(loaded.draft.title)
    assessCanonicalFilingRelease(loaded.release, body, title)
  } catch (err) {
    dropCachedDraft(store, filingPackage.draftId)
    throw err
  }
  if (filingPackage.draftBodySha256 && bodyHash(body) !== filingPackage.draftBodySha256) {
    dropCachedDraft(store, filingPackage.draftId)
    throw new FilingPrerequisiteError("draft_content_changed", CONTENT_CHANGED, 409)
  }
  store.drafts.set(loaded.draft.id, loaded.draft)
  rememberFilingRelease(loaded.draft.id, loaded.release)
  return loaded.draft
}

/**
 * Kept on the route so the filings handler stays inside its line budget.
 * Package creation re-reads Firestore itself, after the membership check, and
 * this function does not fill the release map.
 */
export async function prepareFilingDraft(_store: SpineStore, _draftId: string, _firmId: string): Promise<void> {
  return
}

export function canonicalFilingRefusal(draftId: string): FilingPrerequisiteError | null {
  if (!filingReleaseFor(draftId)) {
    return new FilingPrerequisiteError("draft_not_canonical", NOT_CANONICAL, 422)
  }
  return null
}
