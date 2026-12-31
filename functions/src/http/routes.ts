import type { Operation } from "../p5/common"
import {
  approveMfaDisableOp,
  disableMfaOp,
  enforceMfaForRoleOp,
  generateRecoveryCodesOp,
  syncMfaStatusOp,
} from "../p5/mfa"
import {
  attestIndependentPartnerOp,
  createFirmUserOp,
  deactivateUserOp,
  onboardFirmOp,
  setUserClaimsOp,
} from "../p5/identity"
import { recordGatePassOp } from "../p5/gates"
import { setFirmNumberingOp } from "../d1/client/numberingOp"
import { getClientOp, listClientsOp, registerClientOp } from "../d1/client/ops"
import { getConflictResultOp, getConflictTrailOp, recordPartnerWaiverOp, resolveReviewItemOp, runConflictCheckOp } from "../d1/conflict/ops"
import { advanceStageOp, closeMatterOp, getMatterOp, listMattersOp, openMatterOp } from "../d1/matter/ops"
import { addMatterMemberOp, listMatterMembersOp, removeMatterMemberOp, setMatterMemberRoleOp } from "../d1/matter/members"
import { generateExportOp } from "../d3/vault/generateExport"
import {
  getVaultRecordOp,
  listMatterDocumentsOp,
  saveVersionOp,
  setDocumentLabelsOp,
  revokeShareOp,
  shareDocumentOp,
} from "../d3/vault/viewer"
import {
  getOcrStatusOp,
  getOcrTextOp,
  listLowConfidenceOcrOp,
  reprocessOcrOp,
  reviewOcrOp,
} from "../d3/ocr/ops"
import { buildMatterIndexOp, exportIndexOp, refreshIndexOp } from "../d3/matterIndex/ops"
import { maxUploadRequestBytes } from "@/platform/http/validation"
import { getEntityOp, listAliasesOp, listReviewQueueOp } from "../d1/entity/read"
import { confirmMergeOp, disputeLinkOp, rejectLinkOp } from "../d1/entity/ops"
import { unmergeEntityOp } from "../d1/entity/unmerge"
import { cancelJobOp, getJobOp, listJobsOp, retryFailedJobOp } from "../p2/ops"
import { acknowledgeAlertOp, listAlertsOp, operatorAlertActionOp, resolveAlertOp } from "../alerts/ops"
import { getNotificationsOp, markReadOp, setChannelPrefsOp } from "../p4/notify/ops"
import {
  getDashboardOp,
  getLearningStatsOp,
  getOutstandingOp,
  getRosterPanelOp,
  getTomorrowOp,
} from "../p4/dashboard/ops"
import { committeeBrainOp, getAiUsageOp, setAiKillSwitchOp, setBudgetAlertsOp, setPlatformAiKillSwitchOp } from "../p1/ops"
import { createDraftOp, getDraftOp, listDraftVersionsOp, listDraftsOp, restoreDraftVersionOp, saveDraftVersionOp } from "../d4/drafts"
import { getTypeProfileOp, listDocumentTypesOp } from "../d4/doctypeOps"
import {
  getCitationOp,
  getLandmarksOp,
  getTreatmentOp,
  listCitationPinsOp,
  pinCitationOp,
  searchCitationsOp,
} from "../d5/citationOps"
import {
  createContractOp,
  exportContractOp,
  getContractOp,
  insertClauseOp,
  listContractTypesOp,
  listContractsOp,
  applyTemplateOp,
} from "../d4/contractMaker/ops"
import {
  approveTemplateOp,
  createTemplateOp,
  deleteTemplateOp,
  getTemplateOp,
  listTemplatesOp,
  updateTemplateOp,
} from "../d4/templatesEngine/ops"
import {
  compareVersionsOp,
  exportRiskReportOp,
  getContractReviewOp,
  listContractReviewsOp,
  reviewContractOp,
  REVIEW_UPLOAD_MAX_BODY_BYTES,
} from "../d4/contractReview/ops"
import {
  assembleFromBriefOp,
  captureBriefOp,
  configureSchedulesAndWarrantiesOp,
  exportAgreementOp,
  getBriefOp,
  listAgreementTypesOp,
  listBriefsOp,
} from "../d4/corporateAgreements/ops"
import { approveDraftOp, gateDraftOp, getVerificationReportOp, overrideGateOp } from "../d4/gateOps"
import { generateDraftOp, listSourceMaterialOp } from "../d4/ghostWriter/ops"
import { getStyleProfileOp, ingestStyleCorpusOp, recordDraftFeedbackOp } from "../d4/styleLearner/ops"
import {
  exportCritiqueOp,
  getDraftCritiqueOp,
  listCritiqueInputsOp,
  resolveCritiqueSuggestionOp,
  reviewDraftOp,
} from "../d4/draftCritique/ops"
import {
  exportTrialBriefOp,
  getTrialBriefOp,
  ingestTrialFileOp,
  listTrialSourcesOp,
  refreshTrialBriefOp,
} from "../d7/trialAnalyzer/ops"
import { approveMatterDeletionOp, getDeletionRequestOp, placeLegalHoldOp, releaseLegalHoldOp, requestMatterDeletionOp } from "../retention/ops"
import { browseLibraryOp, bookmarkAuthorityOp, getRelatedJudgmentsOp } from "../d5/library/ops"
import {
  diffSectionVersionsOp,
  getAmendmentsOp,
  getSectionOp,
  getStatuteOp,
  pinStatuteSectionOp,
  searchStatutesOp,
} from "../d5/ops"
import {
  clarifyPropositionOp,
  createResearchNoteOp,
  getResearchNoteOp,
  listResearchNoteVersionsOp,
  listResearchNotesOp,
  researchSearchOp,
  researchSearchStatutesOp,
  runResearchNoteOp,
  saveResearchSessionOp,
  subscribeTopicOp,
} from "../d5/researchOps"
import {
  exportArgumentSetOp,
  generateArgumentsOp,
  generateCounterOp,
  generateRebuttalOp,
  getArgumentSetOp,
  listArgumentSetVersionsOp,
  listArgumentSetsOp,
  updateArgumentPointOp,
} from "../d5/argumentOps"
import {
  exportCompendiumOp,
  generateCompendiumOp,
  getCompendiumOp,
  listCompendiumVersionsOp,
} from "../d5/compendium/ops"
import {
  getInjectionStatusOp,
  injectSourceOp,
  listSourcesOp,
  reindexKnowledgeOp,
  searchKnowledgeOp,
} from "../d5/knowledge/ops"
import {
  getSimilarMattersOp,
  reuseArtifactOp,
  searchInternalOp,
} from "../d5/internalDiscovery/ops"
import {
  extractJudgmentMetaOp,
  exportUnreportedCitationOp,
  getUnreportedOp,
  searchWithSourceFilterOp,
  uploadUnreportedOp,
} from "../d5/unreported/ops"
import {
  buildStrategyOp,
  exportStrategyOp,
  listStrategyInputsOp,
} from "../d5/argumentStrategy/ops"
import {
  exportCrossQuestionsOp,
  generateCrossQuestionsOp,
  listCrossExamSourcesOp,
  reorderCrossQuestionsOp,
} from "../d7/crossExam/ops"
import {
  assignAppearanceOp,
  checkInOp,
  checkOutOp,
  correctAttendanceOp,
  getAttendanceReportOp,
  getCoverageStatsOp,
  getVisitReportOp,
  listAppearancesOp,
  listCourtGeofencesOp,
  recordBriefHolderOp,
  recordHearingOutcomeOp,
  upsertCourtGeofenceOp,
} from "../d6/courtPresence/ops"
import {
  exportRosterSheetOp,
  getRosterByAssociateOp,
  getRosterByCourtOp,
  getRosterHistoryOp,
  markAssociateOp,
  reassignAssociateOp,
  unmarkAssociateOp,
} from "../d6/roster/ops"
import { F02_NEXT_AUTHORITY_ROUTES } from "./f02NextAuthority"
import type { Route } from "./routerRuntime"

/**
 * The `api` route table, with no Cloud Function declaration.
 * `functions/build.mjs` loads this module to reject a duplicate method + path.
 * Declaring `api` (and reading the runtime service account) stays in `router.ts`.
 */

export { buildRouteTable } from "./routerRuntime"

const IDENTITY = "/api/platform/identity"
const GATES = "/api/platform/gates"
const D1_CLIENT = "/api/d1/client"
const D1_CONFLICT = "/api/d1/conflict"
const D1_MATTER = "/api/d1/matter"
const D1_ENTITY = "/api/d1/entity"
/** P2 job engine (P3-10): CORE, no layer flag. */
const PLATFORM_JOBS = "/api/platform/jobs"
/** Operational alerts (audit F43): CORE, no layer flag. */
const PLATFORM_ALERTS = "/api/platform/alerts"
/** P1 AI gateway (P3-60): CORE, no layer flag. */
const PLATFORM_BRAIN = "/api/platform/brain"
/** D4-1 drafting (P4-10): the draft store, the partner override and the approval stand-in. */
const D4_DRAFTING = "/api/d4/drafting"
/** D4-2 intelligence (P4-10): the document-type catalogue, the citation gate and its verification report. */
const D4_INTELLIGENCE = "/api/d4/intelligence"
/** Module 25 Contract Maker. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_CONTRACTS = "/api/d4/contracts"
/** Module 30 Templates Engine. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_TEMPLATES = "/api/d4/templates"
/** Module 26 Contract Review & Risk. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_CONTRACT_REVIEWS = "/api/d4/contract-reviews"
/** Module 12 Ghost Writer. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_GHOSTWRITER = "/api/d4/ghostwriter"
/** Module 15 Style Learner. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_STYLE = "/api/d4/style"
/** L11.1 Draft Reviewer / Critique. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_DRAFT_CRITIQUE = "/api/d4/draft-critique"
/** L12.1 / L13.3 corporate agreements + brief-to-agreement. Outside /api/d4/drafting so the pinned drafting route count stays put. */
const D4_AGREEMENTS = "/api/d4/agreements"
/** Audit F42: matter deletion (two partners, tombstone, saga) and legal holds. CORE, no layer flag. */
const PLATFORM_RETENTION = "/api/platform/retention"
/** P4 Notification Centre (in-app). Outside /api/platform/alerts so the pinned alert route count stays put. */
const PLATFORM_NOTIFY = "/api/platform/notify"
/** L4.8 Command Dashboard. Outside /api/platform/notify so the pinned notify route count stays put. */
const PLATFORM_DASHBOARD = "/api/platform/dashboard"
/** Module 41 / L2.1 court presence and time-log. Outside /api/d1 so the pinned d1 route count stays put. */
const D6_COURT_PRESENCE = "/api/d6/court-presence"
/** L2.2 Associate Roster. Outside /api/d6/court-presence so the court-presence route set stays put. */
const D6_ROSTER = "/api/d6/roster"
/** E2E-API-004: matter export. Outside /api/d1 so the pinned d1 route count stays put. */
const D3_VAULT = "/api/d3/vault"
/** Module 8 Auto-OCR. Outside /api/d1 so the pinned d1 route count stays put. */
const D3_OCR = "/api/d3/ocr"
/** Module 17 Auto-Clerk Virtual Indexer. Outside /api/d3/vault so the pinned vault route count stays put. */
const D3_MATTER_INDEX = "/api/d3/matter-index"
/** D5-2 Law Library Viewer (Module 34) and Module 22 Statutes Viewer share /api/d5/library. */
const D5_LIBRARY = "/api/d5/library"
/** Module 18 Living Research (D5-1). Outside /api/d5/library so the pinned library route count stays put. */
const D5_RESEARCH = "/api/d5/research"
/** Module 19 Arguments & Counter-Args (D5). Outside /api/d5/research so route pins stay stable. */
const D5_ARGUMENTS = "/api/d5/arguments"
/** Module 20 Compendium & Note (D5-1 exportNote). Outside /api/d5/library so the pinned library route count stays put. */
const D5_COMPENDIUM = "/api/d5/compendium"
/** Module 16 Knowledge Injection (Drafting DNA). Outside /api/d5/library so the pinned library route count stays put. */
const D5_KNOWLEDGE = "/api/d5/knowledge"
/** Module 32 Internal Precedent Discovery. Outside /api/d5/knowledge so route pins stay stable. */
const D5_INTERNAL_DISCOVERY = "/api/d5/internal-discovery"
/** L3.5 Unreported Judgments — Manual Library. Outside /api/d5/knowledge so route pins stay stable. */
const D5_UNREPORTED = "/api/d5/unreported"
/** L11.2 Argument Strategist. Outside /api/d5/arguments so pinned route counts stay put. */
const D5_ARGUMENT_STRATEGY = "/api/d5/argument-strategy"
/** D7 Trial Case Analyzer. Selects existing matter documents and drafts. */
const D7_TRIAL = "/api/d7/trial"
/** L11.3 Cross-Examination Question Builder. Outside /api/d5 so pinned route counts stay put. */
const D7_CROSS_EXAM = "/api/d7/cross-exam"

/** A POST route whose rate-limit kind is the operation's own. */
const post = (
  path: string,
  handler: Operation,
  extra: Pick<
    Route,
    | "redactReplay"
    | "idempotency"
    | "maxBodyBytes"
    | "revalidateReplay"
    | "replayAccessDeniedAsNotFound"
    | "replayTrialLive"
    | "replayMatterDeletedAsNotFound"
  > = {}
): Route => ({
  method: "POST",
  path,
  handler,
  kind: handler.kind,
  ...extra,
})

/** A GET route; its data is the query string. */
const get = (path: string, handler: Operation): Route => ({ method: "GET", path, handler, kind: handler.kind })

const LAW_LIBRARY_CACHE = "no-store" as const

const libraryGet = (path: string, handler: Operation): Route => ({
  method: "GET",
  path,
  handler,
  kind: handler.kind,
  cacheControl: LAW_LIBRARY_CACHE,
})

const libraryPost = (path: string, handler: Operation, extra: Pick<Route, "redactReplay" | "idempotency"> = {}): Route => ({
  method: "POST",
  path,
  handler,
  kind: handler.kind,
  cacheControl: LAW_LIBRARY_CACHE,
  ...extra,
})

/**
 * Audit F09 (spec §4): the identity operations whose post-commit Auth step a same-key retry is designed to heal, each
 * idempotent by construction: onboardFirm resumes its firm (FN-1), createFirmUser is deduplicated by the Auth email,
 * setUserClaims re-applies the same role and clearance (or reverts), deactivateUser sets `active: false` again, and
 * disableMfa resumes from its approval. The nine F02 Next-authority POSTs are also
 * `rerun` (http/f02NextAuthority.ts): their domain write is fenced by the Next
 * core, not by a Functions effect marker. Matter export is `rebuild`: the key keeps a digest and the handler runs
 * again. Every other POST route is `once` (or `resume`).
 */
const RERUN = { idempotency: "rerun" } as const

export const ROUTES: readonly Route[] = [
  post(`${IDENTITY}/onboardFirm`, onboardFirmOp, RERUN),
  post(`${IDENTITY}/createFirmUser`, createFirmUserOp, RERUN),
  post(`${IDENTITY}/attestIndependentPartner`, attestIndependentPartnerOp),
  post(`${IDENTITY}/setUserClaims`, setUserClaimsOp, RERUN),
  post(`${IDENTITY}/deactivateUser`, deactivateUserOp, RERUN),
  post(`${IDENTITY}/enforceMfaForRole`, enforceMfaForRoleOp),
  post(`${IDENTITY}/approveMfaDisable`, approveMfaDisableOp),
  post(`${IDENTITY}/disableMfa`, disableMfaOp, RERUN),
  post(`${IDENTITY}/generateRecoveryCodes`, generateRecoveryCodesOp, { redactReplay: true }),
  post(`${IDENTITY}/syncMfaStatus`, syncMfaStatusOp),
  // firmless (platformAdmin): R-5 gate passes; no X-Firm-Id, like onboardFirm (E-26 exception)
  post(`${GATES}/recordGatePass`, recordGatePassOp),
  post(`${D1_CLIENT}/setFirmNumbering`, setFirmNumberingOp),
  post(`${D1_CLIENT}/registerClient`, registerClientOp),
  get(`${D1_CLIENT}/getClient`, getClientOp),
  get(`${D1_CLIENT}/listClients`, listClientsOp),
  post(`${D1_CONFLICT}/runConflictCheck`, runConflictCheckOp),
  get(`${D1_CONFLICT}/getConflictResult`, getConflictResultOp),
  post(`${D1_CONFLICT}/resolveReviewItem`, resolveReviewItemOp),
  post(`${D1_CONFLICT}/recordPartnerWaiver`, recordPartnerWaiverOp),
  get(`${D1_CONFLICT}/getConflictTrail`, getConflictTrailOp),
  post(`${D1_MATTER}/openMatter`, openMatterOp),
  get(`${D1_MATTER}/getMatter`, getMatterOp),
  get(`${D1_MATTER}/listMatters`, listMattersOp),
  get(`${D1_MATTER}/listMatterMembers`, listMatterMembersOp),
  post(`${D1_MATTER}/addMatterMember`, addMatterMemberOp),
  post(`${D1_MATTER}/removeMatterMember`, removeMatterMemberOp),
  post(`${D1_MATTER}/setMatterMemberRole`, setMatterMemberRoleOp),
  post(`${D1_MATTER}/advanceStage`, advanceStageOp),
  post(`${D1_MATTER}/closeMatter`, closeMatterOp),
  get(`${D3_VAULT}/listMatterDocuments`, listMatterDocumentsOp),
  get(`${D3_VAULT}/getVaultRecord`, getVaultRecordOp),
  post(`${D3_VAULT}/generateExport`, generateExportOp, { idempotency: "rebuild" }),
  post(`${D3_VAULT}/saveVersion`, saveVersionOp, { maxBodyBytes: maxUploadRequestBytes }),
  post(`${D3_VAULT}/setDocumentLabels`, setDocumentLabelsOp),
  post(`${D3_VAULT}/shareDocument`, shareDocumentOp),
  post(`${D3_VAULT}/revokeShare`, revokeShareOp),
  get(`${D3_OCR}/getOcrText`, getOcrTextOp),
  get(`${D3_OCR}/getOcrStatus`, getOcrStatusOp),
  get(`${D3_OCR}/listLowConfidenceOcr`, listLowConfidenceOcrOp),
  post(`${D3_OCR}/reprocessOcr`, reprocessOcrOp, { redactReplay: true }),
  post(`${D3_OCR}/reviewOcr`, reviewOcrOp, { redactReplay: true }),
  post(`${D3_MATTER_INDEX}/buildMatterIndex`, buildMatterIndexOp, {
    idempotency: "rebuild",
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D3_MATTER_INDEX}/refreshIndex`, refreshIndexOp, {
    idempotency: "rebuild",
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D3_MATTER_INDEX}/exportIndex`, exportIndexOp, {
    idempotency: "rebuild",
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D1_ENTITY}/listReviewQueue`, listReviewQueueOp),
  get(`${D1_ENTITY}/getEntity`, getEntityOp),
  get(`${D1_ENTITY}/listAliases`, listAliasesOp),
  post(`${D1_ENTITY}/confirmMerge`, confirmMergeOp),
  post(`${D1_ENTITY}/disputeLink`, disputeLinkOp),
  post(`${D1_ENTITY}/rejectLink`, rejectLinkOp),
  post(`${D1_ENTITY}/unmergeEntity`, unmergeEntityOp),
  get(`${PLATFORM_JOBS}/listJobs`, listJobsOp),
  get(`${PLATFORM_JOBS}/getJob`, getJobOp),
  post(`${PLATFORM_JOBS}/retryFailedJob`, retryFailedJobOp),
  post(`${PLATFORM_JOBS}/cancelJob`, cancelJobOp),
  // Audit F43: the partner worklist and the owning role's acknowledgment; the operator's route is firmless (platformAdmin).
  get(`${PLATFORM_ALERTS}/listAlerts`, listAlertsOp),
  post(`${PLATFORM_ALERTS}/acknowledgeAlert`, acknowledgeAlertOp),
  post(`${PLATFORM_ALERTS}/resolveAlert`, resolveAlertOp),
  post(`${PLATFORM_ALERTS}/operatorAlertAction`, operatorAlertActionOp),
  // P4: in-app notification centre. WhatsApp, SMS and email stay disabled.
  get(`${PLATFORM_NOTIFY}/getNotifications`, getNotificationsOp),
  post(`${PLATFORM_NOTIFY}/markRead`, markReadOp, { redactReplay: true, revalidateReplay: true, replayAccessDeniedAsNotFound: true }),
  post(`${PLATFORM_NOTIFY}/setChannelPrefs`, setChannelPrefsOp, { redactReplay: true, revalidateReplay: true, replayAccessDeniedAsNotFound: true }),
  get(`${PLATFORM_DASHBOARD}/getDashboard`, getDashboardOp),
  get(`${PLATFORM_DASHBOARD}/getOutstanding`, getOutstandingOp),
  get(`${PLATFORM_DASHBOARD}/getTomorrow`, getTomorrowOp),
  get(`${PLATFORM_DASHBOARD}/getRosterPanel`, getRosterPanelOp),
  get(`${PLATFORM_DASHBOARD}/getLearningStats`, getLearningStatsOp),
  // Audit F09: a same-key retry after the provider call resumes publication from the operation's receipt.
  post(`${PLATFORM_BRAIN}/committeeBrain`, committeeBrainOp, { idempotency: "resume" }),
  get(`${PLATFORM_BRAIN}/getAiUsage`, getAiUsageOp),
  post(`${PLATFORM_BRAIN}/setBudgetAlerts`, setBudgetAlertsOp),
  post(`${PLATFORM_BRAIN}/setAiKillSwitch`, setAiKillSwitchOp),
  // firmless (platformAdmin): the operator's kill switch across firms; no X-Firm-Id, like recordGatePass
  post(`${PLATFORM_BRAIN}/setPlatformAiKillSwitch`, setPlatformAiKillSwitchOp),
  post(`${D4_DRAFTING}/createDraft`, createDraftOp),
  post(`${D4_DRAFTING}/saveDraftVersion`, saveDraftVersionOp),
  post(`${D4_DRAFTING}/restoreDraftVersion`, restoreDraftVersionOp),
  get(`${D4_DRAFTING}/getDraft`, getDraftOp),
  get(`${D4_DRAFTING}/listDrafts`, listDraftsOp),
  get(`${D4_DRAFTING}/listDraftVersions`, listDraftVersionsOp),
  post(`${D4_DRAFTING}/overrideGate`, overrideGateOp),
  post(`${D4_DRAFTING}/approveDraft`, approveDraftOp),
  get(`${D4_INTELLIGENCE}/listDocumentTypes`, listDocumentTypesOp),
  get(`${D4_INTELLIGENCE}/getTypeProfile`, getTypeProfileOp),
  post(`${D4_INTELLIGENCE}/gateDraft`, gateDraftOp),
  get(`${D4_INTELLIGENCE}/getVerificationReport`, getVerificationReportOp),
  post(`${D4_CONTRACTS}/createContract`, createContractOp),
  get(`${D4_CONTRACTS}/listContractTypes`, listContractTypesOp),
  post(`${D4_CONTRACTS}/insertClause`, insertClauseOp),
  get(`${D4_CONTRACTS}/exportContract`, exportContractOp),
  get(`${D4_CONTRACTS}/getContract`, getContractOp),
  get(`${D4_CONTRACTS}/listContracts`, listContractsOp),
  post(`${D4_TEMPLATES}/createTemplate`, createTemplateOp),
  post(`${D4_TEMPLATES}/updateTemplate`, updateTemplateOp),
  post(`${D4_TEMPLATES}/approveTemplate`, approveTemplateOp),
  post(`${D4_TEMPLATES}/deleteTemplate`, deleteTemplateOp),
  get(`${D4_TEMPLATES}/listTemplates`, listTemplatesOp),
  get(`${D4_TEMPLATES}/getTemplate`, getTemplateOp),
  post(`${D4_TEMPLATES}/applyTemplate`, applyTemplateOp),
  post(`${D4_CONTRACT_REVIEWS}/reviewContract`, reviewContractOp, {
    maxBodyBytes: REVIEW_UPLOAD_MAX_BODY_BYTES,
    revalidateReplay: true,
  }),
  get(`${D4_CONTRACT_REVIEWS}/compareVersions`, compareVersionsOp),
  get(`${D4_CONTRACT_REVIEWS}/exportRiskReport`, exportRiskReportOp),
  get(`${D4_CONTRACT_REVIEWS}/getContractReview`, getContractReviewOp),
  get(`${D4_CONTRACT_REVIEWS}/listContractReviews`, listContractReviewsOp),
  post(`${D4_GHOSTWRITER}/generateDraft`, generateDraftOp, { redactReplay: true }),
  get(`${D4_GHOSTWRITER}/listSourceMaterial`, listSourceMaterialOp),
  post(`${D4_STYLE}/ingestStyleCorpus`, ingestStyleCorpusOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D4_STYLE}/getStyleProfile`, getStyleProfileOp),
  post(`${D4_STYLE}/recordDraftFeedback`, recordDraftFeedbackOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D4_DRAFT_CRITIQUE}/listCritiqueInputs`, listCritiqueInputsOp),
  post(`${D4_DRAFT_CRITIQUE}/reviewDraft`, reviewDraftOp, {
    maxBodyBytes: maxUploadRequestBytes,
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D4_DRAFT_CRITIQUE}/getDraftCritique`, getDraftCritiqueOp),
  post(`${D4_DRAFT_CRITIQUE}/resolveCritiqueSuggestion`, resolveCritiqueSuggestionOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D4_DRAFT_CRITIQUE}/exportCritique`, exportCritiqueOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D4_AGREEMENTS}/listAgreementTypes`, listAgreementTypesOp),
  post(`${D4_AGREEMENTS}/captureBrief`, captureBriefOp),
  get(`${D4_AGREEMENTS}/getBrief`, getBriefOp),
  get(`${D4_AGREEMENTS}/listBriefs`, listBriefsOp),
  post(`${D4_AGREEMENTS}/assembleFromBrief`, assembleFromBriefOp),
  post(`${D4_AGREEMENTS}/configureSchedulesAndWarranties`, configureSchedulesAndWarrantiesOp),
  get(`${D4_AGREEMENTS}/exportAgreement`, exportAgreementOp),
  // Audit F42: a partner requests a matter's deletion, a second partner approves it; holds stop it.
  post(`${PLATFORM_RETENTION}/requestMatterDeletion`, requestMatterDeletionOp),
  post(`${PLATFORM_RETENTION}/approveMatterDeletion`, approveMatterDeletionOp),
  get(`${PLATFORM_RETENTION}/getDeletionRequest`, getDeletionRequestOp),
  post(`${PLATFORM_RETENTION}/placeLegalHold`, placeLegalHoldOp),
  post(`${PLATFORM_RETENTION}/releaseLegalHold`, releaseLegalHoldOp),
  libraryGet(`${D5_LIBRARY}/browseLibrary`, browseLibraryOp),
  libraryGet(`${D5_LIBRARY}/getRelatedJudgments`, getRelatedJudgmentsOp),
  libraryPost(`${D5_LIBRARY}/bookmarkAuthority`, bookmarkAuthorityOp),
  // Module 21: citation viewer. Reads the corpus port. The pin is the only write.
  get(`${D5_LIBRARY}/searchCitations`, searchCitationsOp),
  get(`${D5_LIBRARY}/getCitation`, getCitationOp),
  get(`${D5_LIBRARY}/getLandmarks`, getLandmarksOp),
  get(`${D5_LIBRARY}/getTreatment`, getTreatmentOp),
  get(`${D5_LIBRARY}/listCitationPins`, listCitationPinsOp),
  post(`${D5_LIBRARY}/pinCitation`, pinCitationOp),
  // Module 22: statutes viewer.
  get(`${D5_LIBRARY}/searchStatutes`, searchStatutesOp),
  get(`${D5_LIBRARY}/getStatute`, getStatuteOp),
  get(`${D5_LIBRARY}/getSection`, getSectionOp),
  get(`${D5_LIBRARY}/getAmendments`, getAmendmentsOp),
  get(`${D5_LIBRARY}/diffSectionVersions`, diffSectionVersionsOp),
  post(`${D5_LIBRARY}/pinStatuteSection`, pinStatuteSectionOp),
  // Module 18: Living Research workspace (blended search, sessions, notes shelf).
  get(`${D5_RESEARCH}/search`, researchSearchOp),
  get(`${D5_RESEARCH}/searchStatutes`, researchSearchStatutesOp),
  post(`${D5_RESEARCH}/saveResearchSession`, saveResearchSessionOp, { idempotency: "rebuild", revalidateReplay: true }),
  post(`${D5_RESEARCH}/subscribeTopic`, subscribeTopicOp, { revalidateReplay: true }),
  post(`${D5_RESEARCH}/clarifyProposition`, clarifyPropositionOp, { redactReplay: true, revalidateReplay: true }),
  post(`${D5_RESEARCH}/createResearchNote`, createResearchNoteOp, { revalidateReplay: true }),
  get(`${D5_RESEARCH}/getResearchNote`, getResearchNoteOp),
  get(`${D5_RESEARCH}/listResearchNotes`, listResearchNotesOp),
  get(`${D5_RESEARCH}/listResearchNoteVersions`, listResearchNoteVersionsOp),
  post(`${D5_RESEARCH}/runResearchNote`, runResearchNoteOp, { idempotency: "rebuild", revalidateReplay: true }),
  post(`${D5_ARGUMENTS}/generateArguments`, generateArgumentsOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_ARGUMENTS}/generateCounter`, generateCounterOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_ARGUMENTS}/generateRebuttal`, generateRebuttalOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_ARGUMENTS}/updateArgumentPoint`, updateArgumentPointOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D5_ARGUMENTS}/getArgumentSet`, getArgumentSetOp),
  get(`${D5_ARGUMENTS}/listArgumentSets`, listArgumentSetsOp),
  get(`${D5_ARGUMENTS}/listArgumentSetVersions`, listArgumentSetVersionsOp),
  post(`${D5_ARGUMENTS}/exportArgumentSet`, exportArgumentSetOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // Module 16: partner-supplied Drafting DNA, treatises, notes, precedents. Keyword index only.
  post(`${D5_KNOWLEDGE}/injectSource`, injectSourceOp, {
    maxBodyBytes: maxUploadRequestBytes,
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_KNOWLEDGE}/reindexKnowledge`, reindexKnowledgeOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D5_KNOWLEDGE}/listSources`, listSourcesOp),
  get(`${D5_KNOWLEDGE}/getInjectionStatus`, getInjectionStatusOp),
  get(`${D5_KNOWLEDGE}/searchKnowledge`, searchKnowledgeOp),
  // Module 32: firm-internal keyword discovery across drafts, arguments, notes and compendiums.
  get(`${D5_INTERNAL_DISCOVERY}/searchInternal`, searchInternalOp),
  get(`${D5_INTERNAL_DISCOVERY}/getSimilarMatters`, getSimilarMattersOp),
  post(`${D5_INTERNAL_DISCOVERY}/reuseArtifact`, reuseArtifactOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // L3.5: manual unreported-judgment library. Separate folder; never mixed with the reported corpus.
  post(`${D5_UNREPORTED}/extractJudgmentMeta`, extractJudgmentMetaOp, {
    maxBodyBytes: maxUploadRequestBytes,
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_UNREPORTED}/uploadUnreported`, uploadUnreportedOp, {
    maxBodyBytes: maxUploadRequestBytes,
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D5_UNREPORTED}/getUnreported`, getUnreportedOp),
  get(`${D5_UNREPORTED}/searchWithSourceFilter`, searchWithSourceFilterOp),
  post(`${D5_UNREPORTED}/exportUnreportedCitation`, exportUnreportedCitationOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // L11.2: advisory deployment plan from an existing argument set. Recomputed, never stored.
  get(`${D5_ARGUMENT_STRATEGY}/listStrategyInputs`, listStrategyInputsOp),
  post(`${D5_ARGUMENT_STRATEGY}/buildStrategy`, buildStrategyOp, {
    idempotency: "rebuild",
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D5_ARGUMENT_STRATEGY}/exportStrategy`, exportStrategyOp, {
    idempotency: "rebuild",
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // L11.3: witness cross-examination questions. Recomputed, never stored. Advisory and download only.
  get(`${D7_CROSS_EXAM}/listCrossExamSources`, listCrossExamSourcesOp),
  post(`${D7_CROSS_EXAM}/generateCrossQuestions`, generateCrossQuestionsOp, {
    idempotency: "rebuild",
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D7_CROSS_EXAM}/reorderCrossQuestions`, reorderCrossQuestionsOp, {
    idempotency: "rebuild",
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D7_CROSS_EXAM}/exportCrossQuestions`, exportCrossQuestionsOp, {
    idempotency: "rebuild",
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // Module 20: citation package from a research note and matter pins. Download only.
  post(`${D5_COMPENDIUM}/generateCompendium`, generateCompendiumOp, { redactReplay: true, revalidateReplay: true }), // m20-redact-replay
  get(`${D5_COMPENDIUM}/getCompendium`, getCompendiumOp),
  get(`${D5_COMPENDIUM}/listCompendiumVersions`, listCompendiumVersionsOp),
  get(`${D5_COMPENDIUM}/exportCompendium`, exportCompendiumOp),
  post(`${D6_COURT_PRESENCE}/upsertCourtGeofence`, upsertCourtGeofenceOp),
  get(`${D6_COURT_PRESENCE}/listCourtGeofences`, listCourtGeofencesOp),
  post(`${D6_COURT_PRESENCE}/assignAppearance`, assignAppearanceOp),
  post(`${D6_COURT_PRESENCE}/recordBriefHolder`, recordBriefHolderOp),
  post(`${D6_COURT_PRESENCE}/recordHearingOutcome`, recordHearingOutcomeOp),
  get(`${D6_COURT_PRESENCE}/listAppearances`, listAppearancesOp),
  get(`${D6_COURT_PRESENCE}/getCoverageStats`, getCoverageStatsOp),
  post(`${D6_COURT_PRESENCE}/checkIn`, checkInOp),
  post(`${D6_COURT_PRESENCE}/checkOut`, checkOutOp),
  post(`${D6_COURT_PRESENCE}/correctAttendance`, correctAttendanceOp),
  get(`${D6_COURT_PRESENCE}/getVisitReport`, getVisitReportOp),
  get(`${D6_COURT_PRESENCE}/getAttendanceReport`, getAttendanceReportOp),
  // L2.2: partner markings bound to the matter; the sheet is generated from stored appearances.
  post(`${D6_ROSTER}/markAssociate`, markAssociateOp, {
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D6_ROSTER}/unmarkAssociate`, unmarkAssociateOp, {
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  post(`${D6_ROSTER}/reassignAssociate`, reassignAssociateOp, {
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  get(`${D6_ROSTER}/getRosterByCourt`, getRosterByCourtOp),
  get(`${D6_ROSTER}/getRosterByAssociate`, getRosterByAssociateOp),
  get(`${D6_ROSTER}/getRosterHistory`, getRosterHistoryOp),
  post(`${D6_ROSTER}/exportRosterSheet`, exportRosterSheetOp, {
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
  }),
  // D7 Trial Case Analyzer: existing documents and drafts only. No OCR, split, or court dispatch.
  get(`${D7_TRIAL}/listTrialSources`, listTrialSourcesOp),
  post(`${D7_TRIAL}/ingestTrialFile`, ingestTrialFileOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
    replayTrialLive: true,
    replayMatterDeletedAsNotFound: true,
  }),
  get(`${D7_TRIAL}/getTrialBrief`, getTrialBriefOp),
  post(`${D7_TRIAL}/refreshTrialBrief`, refreshTrialBriefOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
    replayTrialLive: true,
    replayMatterDeletedAsNotFound: true,
  }),
  post(`${D7_TRIAL}/exportTrialBrief`, exportTrialBriefOp, {
    redactReplay: true,
    revalidateReplay: true,
    replayAccessDeniedAsNotFound: true,
    replayTrialLive: true,
    replayMatterDeletedAsNotFound: true,
  }),
  // Audit F02: the nine Next domain routes, authorised here and served by the Next core in-process.
  ...F02_NEXT_AUTHORITY_ROUTES,
]

