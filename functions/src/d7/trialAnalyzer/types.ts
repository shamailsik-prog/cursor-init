/**
 * D7 Trial Case Analyzer — stored brief and source shapes.
 * Grounded-only: every fact carries a sourceRef. Analytical sections that need
 * lawyer input are labelled as such. No confidence percentages.
 */
import type { Classification } from "@/platform/p1/types"

export const TRIAL_BRIEFS = "trial_briefs"
export const TRIAL_STATUSES = ["fresh", "stale"] as const
export type TrialStatus = (typeof TRIAL_STATUSES)[number]

export const SOURCE_KINDS = ["document", "draft"] as const
export type TrialSourceKind = (typeof SOURCE_KINDS)[number]

export const PAGE_UNKNOWN = "page unknown"
export const LAWYER_INPUT = "Needs lawyer input"
export const UNREAD_REASON = "unreadable or image-only; contents not invented"

export type TrialSourceRef = {
  kind: TrialSourceKind
  id: string
  title: string
  page: number | null
  line: number
  pageUnknown: boolean
  citation: string
  /** Set when the quoted text is a lawyer transcription, not the original file. */
  citedAs?: "transcription"
}

export type TrialChronologyItem = {
  date: string
  event: string
  sourceRef: TrialSourceRef
  verificationStatus?: "UNVERIFIED"
}

export type TrialOrderItem = {
  date: string | null
  effect: string
  stage: string
  sourceRef: TrialSourceRef
  verificationStatus?: "UNVERIFIED"
}

export type TrialPoint = {
  point: string
  sourceRef: TrialSourceRef
  lawyerInput: boolean
  verificationStatus?: "UNVERIFIED"
}

export type TrialOverview = {
  caseOverview: string
  originOfControversy: string
  chronologicalNarrative: string
  currentStage: string
  strongPoints: TrialPoint[]
  weakPoints: TrialPoint[]
  assessmentAndNextSteps: string
}

export type TrialUnreadItem = {
  kind: TrialSourceKind
  id: string
  title: string
  reason: string
}

export type TrialBriefRecord = {
  firmId: string
  matterId: string
  classification: Classification
  status: TrialStatus
  groundedOnly: true
  sources: Array<{
    kind: TrialSourceKind
    id: string
    title: string
    fingerprint: string
    confirmedPage: number | null
  }>
  chronology: TrialChronologyItem[]
  undated: TrialChronologyItem[]
  orders: TrialOrderItem[]
  unread: TrialUnreadItem[]
  overview: TrialOverview
}
