import { createHash } from "node:crypto"
import {
  rankOf,
  rankOfStoredOrMax,
  type AuditEntry,
  type FilingPackage,
  type SpineStore,
} from "@/platform/spine/store"
import { PublicError } from "@/platform/http/publicError"
import type { Produced } from "@/platform/d4/checklist"
import {
  attestFilingChecklistForRelease,
  parseFilingProduced,
  requireFilingChecklistForRelease,
  stampFilingProduced,
} from "@/platform/d4/filingChecklistGate"
import type { FilingDecisionOutcome, FilingRepository } from "@/platform/persistence/spineRepositories"
import { isClassification, type Classification } from "@/platform/p1/types"
import { checkPermission } from "@/platform/p5/checkPermission"
import {
  gatedDraftText,
  ownCaseReferenceMatcher,
  type DraftPreflightInput,
} from "@/services/d4-1/drafts"
import { extractCitations } from "@/services/d4-2/citations"
import { requireSupportedDraftBody, requireSupportedDraftTitle } from "@/services/d4-2/draftCharset"
import { resolvePersistenceMode } from "@/platform/persistence/runtimeRepositories"
import {
  assessCanonicalFilingRelease,
  assertApproverStillStanding,
  assertOverrideRecorderStillStanding,
  assertPackageDeciderIndependent,
  canonicalFilingRefusal,
  FilingPrerequisiteError,
  installFreshFunctionsDraft,
  filingReleaseFor,
} from "@/services/d4-3/canonicalFilingDraft"

export { FilingPrerequisiteError, prepareFilingDraft, canonicalDecisionDraft } from "@/services/d4-3/canonicalFilingDraft"
export { PackageAlreadyOpenError } from "@/platform/d4/filingSlot"
import { verifyCitations } from "@/services/d4-2/draftingIntelligence"
import type { PartnerOverride } from "@/services/d4-2/partnerOverride"

/** sha256 (hex, UTF-8) of a draft body — pinned on the package at creation. */
export function draftBodySha256(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex")
}

/** The draft changed after the package was created (review R1 #5): approval is refused. */
export class DraftChangedError extends PublicError {
  readonly code = "draft_changed"
  constructor() {
    super("draft changed since the filing package was created; create a new package")
    this.name = "DraftChangedError"
  }
}

/**
 * The package was already approved or rejected (final audit F2): a decision is one-shot, so a
 * later or concurrent decision is refused (409 package_already_decided) and changes nothing.
 */
export class PackageAlreadyDecidedError extends PublicError {
  readonly code = "package_already_decided"
  constructor() {
    super("filing package already decided")
    this.name = "PackageAlreadyDecidedError"
  }
}

/** Override rows carry the matter's classification (review R1 #7), never a caller-supplied one. */
function overrideAuditClassification(store: SpineStore, matterId: string): Classification {
  const label = store.matters.get(matterId)?.classification
  return isClassification(label) ? label : "privileged-restricted"
}

/**
 * A Next draft stays locked while any package referencing it is pending or approved.
 * A Functions approval lock is not this flag: reject must not clear it.
 */
export async function lockFilingDraft(
  setLocked: (id: string, locked: boolean) => Promise<unknown> | unknown,
  _store: SpineStore,
  draftId: string,
  locked: boolean
): Promise<void> {
  if (resolvePersistenceMode() === "firestore" || filingReleaseFor(draftId)?.origin === "functions") return
  await setLocked(draftId, locked)
}

/** A draft stays locked while any package referencing it is pending or approved. */
export function draftShouldBeLocked(store: SpineStore, draftId: string): boolean {
  for (const pkg of store.filingPackages.values()) {
    if (pkg.draftId === draftId && (pkg.status === "pending_partner_approval" || pkg.status === "approved")) {
      return true
    }
  }
  return false
}

export async function createFilingPackage(
  store: SpineStore,
  input: {
    actorId: string
    matterId: string
    draftId: string
    preflight: DraftPreflightInput
  },
  repos?: { filings: Pick<FilingRepository, "create"> }
): Promise<{
  filingPackage: FilingPackage
  preflight: { ok: true; citationStatus: FilingPackage["citationStatus"]; citations: []; temporal: [] }
}> {
  const actor = store.users.get(input.actorId)
  if (!actor) throw new PublicError("unknown actor")
  const matter = store.matters.get(input.matterId)
  if (!matter) throw new PublicError("unknown matter")
  const permission = checkPermission(store, actor.id, "draft", input.matterId)
  if (!permission.allow) throw new PublicError("unknown draft")
  if (resolvePersistenceMode() === "firestore") {
    await installFreshFunctionsDraft(store, input.draftId, actor.firmId, input.matterId)
  }
  const draft = store.drafts.get(input.draftId)
  if (!draft || draft.matterId !== input.matterId || draft.firmId !== actor.firmId) throw new PublicError("unknown draft")
  if (rankOfStoredOrMax(draft.classification) < rankOfStoredOrMax(matter.classification)) {
    throw new PublicError("draft classification cannot be lower than matter classification")
  }
  // R4-4: the stored body may be raw (a client-SDK edit of an unlocked draft): normalise it at
  // read time — refused (422 unsupported_characters) if it fails the charset check — and pin and
  // analyse the normalised form.
  const body = requireSupportedDraftBody(draft.body)
  const title = requireSupportedDraftTitle(draft.title)
  // The Next preflight is not a citation gate. A package exists only after gateDraft and
  // approveDraft, recorded on the draft as filingRelease.
  const missing = canonicalFilingRefusal(draft.id)
  if (missing) throw missing
  const release = filingReleaseFor(draft.id)!
  const assessed = assessCanonicalFilingRelease(release, body, title)
  if (resolvePersistenceMode() === "firestore") {
    await assertApproverStillStanding(release, actor.firmId, input.matterId)
    await assertOverrideRecorderStillStanding(release, actor.firmId, input.matterId)
  }
  const filingPackage: FilingPackage = {
    id: store.id("pkg"),
    firmId: matter.firmId,
    matterId: matter.id,
    draftId: draft.id,
    classification: draft.classification,
    citationStatus: assessed.citationStatus,
    temporalAllOk: assessed.temporalAllOk,
    status: "pending_partner_approval",
    createdBy: actor.id,
    createdAt: Date.now(),
    approvedBy: null,
    approvalReason: null,
    draftBodySha256: draftBodySha256(body),
    draftVersion: filingReleaseFor(draft.id)?.currentVersion,
    citedRefs: [
      ...new Set(
        extractCitations(gatedDraftText(title, body), {
          isOwnCaseReference: ownCaseReferenceMatcher(matter),
        })
      ),
    ],
  }
  if (repos) await repos.filings.create(filingPackage)
  store.filingPackages.set(filingPackage.id, filingPackage)
  if (filingReleaseFor(draft.id)?.origin !== "functions") {
    store.drafts.set(draft.id, { ...draft, locked: true })
  }
  store.audit.push({
    action: "filing_package_create",
    actorId: actor.id,
    target: filingPackage.id,
    classification: filingPackage.classification,
  })
  return {
    filingPackage,
    preflight: { ok: true, citationStatus: assessed.citationStatus, citations: [], temporal: [] },
  }
}

export type FilingPackageDecisionInput = {
  actorId: string
  packageId: string
  decision: "approve" | "reject"
  reason: string
  /**
   * Draft text loaded from the durable repository by the caller; defaults to the stored draft.
   * Approval requires sha256(draftBody) to equal the package's pinned draftBodySha256.
   */
  draftBody?: string
  /** Draft title from the durable repository (R4-2); defaults to the stored draft's title. */
  draftTitle?: string
  /** The approving partner's own override of a non-VERIFIED gate result (resolved from the session). */
  partnerOverride?: PartnerOverride
  /** What the filing already contains. A client `by` on a tick is ignored; the partner id is used. */
  filingProduced?: unknown
  /** Document type of the draft this package files. Empty or unknown fails closed on approval. */
  documentTypeId?: unknown
  /** Server timestamp shared by the pre-check and the transaction re-check. */
  attestedAt?: string
}

/** A validated decision not yet applied: the decided package (a copy) and its audit rows. */
export type FilingPackageDecision = {
  decided: FilingPackage
  /** Pushed to the audit log only when the decision is applied (the winner's rows only). */
  auditRows: AuditEntry[]
  /**
   * Set only for an approval. The transaction re-checks this produced set against the draft
   * re-read inside the write, and stores the ticks with `by` and `at`.
   */
  release?: { produced: Produced; by: string; at: string }
}

/**
 * Validates a decision against the package as stored now and returns it without changing
 * anything (final audit F2). Refuses with PackageAlreadyDecidedError unless the package is
 * still pending_partner_approval. The caller applies it with `applyFilingPackageDecision`
 * once the durable conditional update (`FilingRepository.decideIfPending`) has won.
 */
export function planFilingPackageDecision(
  store: SpineStore,
  input: FilingPackageDecisionInput
): FilingPackageDecision {
  const actor = store.users.get(input.actorId)
  if (!actor) throw new PublicError("unknown actor")
  if (actor.role !== "partner") throw new PublicError("partner role required", "role_not_permitted", 403)
  if (!input.reason.trim()) throw new PublicError("reason is required")
  const filingPackage = store.filingPackages.get(input.packageId)
  if (!filingPackage) throw new PublicError("unknown filing package")
  if (filingPackage.firmId !== actor.firmId) throw new PublicError("cross-firm decision denied")
  const permission = checkPermission(store, actor.id, "draft", filingPackage.matterId)
  if (!permission.allow) throw new PublicError(`permission denied: ${permission.reason}`)
  if (filingPackage.status !== "pending_partner_approval") throw new PackageAlreadyDecidedError()
  const auditRows: AuditEntry[] = []
  let release: FilingPackageDecision["release"]
  if (input.decision === "approve") {
    const functionsRelease = filingReleaseFor(filingPackage.draftId)
    if (functionsRelease?.origin === "functions") assertPackageDeciderIndependent(actor.id, functionsRelease)
    // E-22: approval is blocked on any non-VERIFIED result, re-checked now (treatments can
    // change between package creation and approval). Fails closed without the draft text.
    const draftBody = input.draftBody ?? store.drafts.get(filingPackage.draftId)?.body
    if (typeof draftBody !== "string") {
      throw new PublicError("preflight blocked approval: draft unavailable for the citation gate")
    }
    // Review round 3: a body with disguising characters is refused before anything else; so is a
    // title (R4-2: client-SDK title edits are allowed on locked drafts, so it is re-read here).
    // R4-4: hash and analyse the normalised body (a raw client-SDK body is normalised here).
    const body = requireSupportedDraftBody(draftBody)
    const draftTitle = requireSupportedDraftTitle(input.draftTitle ?? store.drafts.get(filingPackage.draftId)?.title ?? "")
    // The body being approved must be the body the gate checked at creation (fails closed for
    // a legacy package without a pinned hash).
    if (!filingPackage.draftBodySha256 || draftBodySha256(body) !== filingPackage.draftBodySha256) {
      throw new DraftChangedError()
    }
    // A Functions release was re-assessed on this request. The Next citation
    // engine is not a second gate for that draft. Memory drafts still use it.
    const packageMatter = store.matters.get(filingPackage.matterId)
    if (filingReleaseFor(filingPackage.draftId)?.origin !== "functions") {
      // Body citations (re-extracted) plus the refs listed at creation (review R1 #8).
      const refs = [
        ...extractCitations(
          gatedDraftText(draftTitle, body),
          packageMatter ? { isOwnCaseReference: ownCaseReferenceMatcher(packageMatter) } : {}
        ),
        ...(filingPackage.citedRefs ?? []),
      ]
      const gate = verifyCitations(store, refs, input.partnerOverride, {
        actorId: actor.id,
        firmId: filingPackage.firmId,
      })
      if (gate.blocked) {
        throw new PublicError(`preflight blocked approval: citation gate ${gate.status}`)
      }
      if (gate.overridden && input.partnerOverride) {
        auditRows.push({
          action: "citation_gate_override",
          actorId: actor.id,
          target: filingPackage.matterId,
          classification: overrideAuditClassification(store, filingPackage.matterId),
          reason: input.partnerOverride.reason.trim(),
          overriddenAuthorities: gate.findings
            .filter((f) => f.status !== "VERIFIED")
            .map((f) => `${f.ref}:${f.status}`),
        })
      }
    }
    // A-6: the citation gate has passed. An open, empty, or unknown filing checklist refuses
    // the approval. The client's tick `by` is replaced with the authenticated partner.
    const produced = parseFilingProduced(input.filingProduced)
    const by = actor.id
    const at = input.attestedAt ?? new Date().toISOString()
    const documentTypeId = input.documentTypeId ?? store.drafts.get(filingPackage.draftId)?.templateId ?? ""
    requireFilingChecklistForRelease(documentTypeId, stampFilingProduced(produced, by, at))
    release = { produced, by, at }
  }
  const decided: FilingPackage = {
    ...filingPackage,
    status: input.decision === "approve" ? "approved" : "rejected",
    approvedBy: actor.id,
    approvalReason: input.reason,
  }
  auditRows.push({
    action:
      input.decision === "approve"
        ? "filing_package_approve"
        : "filing_package_reject",
    actorId: actor.id,
    target: filingPackage.id,
    classification: filingPackage.classification,
    reason: input.reason,
  })
  return { decided, auditRows, ...(release ? { release } : {}) }
}

/** The fields a decision writes (the durable conditional update's patch). */
export function filingPackageDecisionPatch(
  decided: FilingPackage
): Pick<FilingPackage, "status" | "approvedBy" | "approvalReason"> {
  return { status: decided.status, approvedBy: decided.approvedBy, approvalReason: decided.approvalReason }
}

/**
 * Writes an approval only after `decideIfPending` re-checks the checklist on the draft read
 * inside that update. A throw from the re-check writes nothing. A package the repository does
 * not hold yet is created only after the same check.
 */
export async function commitFilingPackageDecision(
  filings: Pick<FilingRepository, "decideIfPending" | "create">,
  decision: FilingPackageDecision,
  readDraft: (draftId: string) => Promise<{ templateId?: string } | null | undefined>,
): Promise<FilingDecisionOutcome> {
  const release = decision.release
  const won = await filings.decideIfPending(
    decision.decided.id,
    filingPackageDecisionPatch(decision.decided),
    release
      ? {
          beforeWrite: async (ctx) => {
            // The transaction read wins. A Functions draft is re-read here, including
            // its version body, so a delete or a later edit cannot approve.
            const durable = (await ctx.getDraft(decision.decided.draftId)) as
              | (Record<string, unknown> & { templateId?: string })
              | null
            const functionsRow =
              !!durable &&
              typeof durable.documentTypeId === "string" &&
              typeof durable.currentVersion === "number"
            if (resolvePersistenceMode() === "firestore" && !durable) {
              throw new FilingPrerequisiteError(
                "draft_not_canonical",
                "filing requires a draft that passed the citation gate and partner approval",
                422
              )
            }
            if (functionsRow && durable) {
              if (durable.status !== "approved" || durable.locked !== true) {
                throw new FilingPrerequisiteError("draft_not_approved", "draft is not approved and locked", 409)
              }
              const rawBody = typeof durable.body === "string" ? durable.body : ""
              const body = requireSupportedDraftBody(rawBody)
              if (!decision.decided.draftBodySha256 || draftBodySha256(body) !== decision.decided.draftBodySha256) {
                throw new FilingPrerequisiteError("draft_content_changed", "draft content changed after the citation gate", 409)
              }
            }
            const draft = durable ?? (await readDraft(decision.decided.draftId)) ?? null
            const typeId =
              draft?.templateId ||
              (draft && typeof (draft as { documentTypeId?: unknown }).documentTypeId === "string"
                ? (draft as { documentTypeId: string }).documentTypeId
                : "")
            return attestFilingChecklistForRelease(typeId, release.produced, release.by, release.at)
          },
        }
      : undefined,
  )
  if (won.kind !== "missing") return won
  if (!release) {
    await filings.create(decision.decided)
    return { kind: "decided", row: decision.decided }
  }
  const draft = await readDraft(decision.decided.draftId)
  const filingChecklist = attestFilingChecklistForRelease(draft?.templateId ?? "", release.produced, release.by, release.at)
  const row: FilingPackage = { ...decision.decided, filingChecklist }
  await filings.create(row)
  return { kind: "decided", row }
}

export function applyFilingPackageDecision(store: SpineStore, decision: FilingPackageDecision): FilingPackage {
  const { decided } = decision
  store.filingPackages.set(decided.id, decided)
  const draft = store.drafts.get(decided.draftId)
  if (draft && filingReleaseFor(draft.id)?.origin !== "functions") {
    store.drafts.set(draft.id, { ...draft, locked: draftShouldBeLocked(store, draft.id) })
  }
  store.audit.push(...decision.auditRows)
  return decided
}

/**
 * Plans and applies a decision in one synchronous step (in-process callers; atomic in the
 * single-threaded spine). Routes that persist use plan + decideIfPending + apply instead.
 */
export function decideFilingPackage(store: SpineStore, input: FilingPackageDecisionInput): FilingPackage {
  const decision = planFilingPackageDecision(store, input)
  if (!decision.release) return applyFilingPackageDecision(store, decision)
  const draft = store.drafts.get(decision.decided.draftId)
  const filingChecklist = attestFilingChecklistForRelease(
    draft?.templateId ?? "",
    decision.release.produced,
    decision.release.by,
    decision.release.at,
  )
  return applyFilingPackageDecision(store, { ...decision, decided: { ...decision.decided, filingChecklist } })
}

export function listFilingPackages(
  store: SpineStore,
  input: {
    userId: string
    matterId?: string
    limit: number
    cursor: number
  }
): {
  items: FilingPackage[]
  total: number
  nextCursor: string | null
} {
  const user = store.users.get(input.userId)
  if (!user) throw new PublicError("unknown user")
  const visible = [...store.filingPackages.values()]
    .filter((row) => row.firmId === user.firmId)
    .filter((row) => (input.matterId ? row.matterId === input.matterId : true))
    .filter((row) => {
      const permission = checkPermission(store, user.id, "draft", row.matterId)
      if (!permission.allow) return false
      return rankOf(user.clearanceLevel) >= rankOfStoredOrMax(row.classification)
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  const page = visible.slice(input.cursor, input.cursor + input.limit)
  const nextCursor =
    input.cursor + page.length < visible.length
      ? String(input.cursor + page.length)
      : null
  return {
    items: page,
    total: visible.length,
    nextCursor,
  }
}
