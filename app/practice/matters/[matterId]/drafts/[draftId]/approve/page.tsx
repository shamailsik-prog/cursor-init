"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { getChecklistForType } from "@/platform/d4/checklist"
import { getDocumentType, reviewChecklistOf } from "@/platform/d4/doctypes"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { approvalLockOf, draftIdOf, judgeStep } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type GateView = { status?: string; resultId?: string; version?: number }
type OverrideView = { overrideId?: string; by?: string; reason?: string; invalidated?: boolean }
type Report = { gateResult?: GateView | null; override?: OverrideView | null; current?: boolean }
type DraftRead = {
  documentTypeId?: string
  draftId?: string
  createdBy?: string
  contentEditedBy?: string
  contentContributorIds?: string[]
}

function ApproveScreen() {
  const params = useParams<{ matterId: string; draftId: string }>()
  const { matterId, draftId } = params
  const { auth, ready, signedIn } = useLawyerAuth()
  const [draftCall, setDraftCall] = useState<LawyerCall | null>(null)
  const [reportCall, setReportCall] = useState<LawyerCall | null>(null)
  const [documentTypeId, setDocumentTypeId] = useState("")
  const [createdBy, setCreatedBy] = useState("")
  const [contentEditedBy, setContentEditedBy] = useState("")
  const [contentContributorIds, setContentContributorIds] = useState<string[]>([])
  const [gate, setGate] = useState<GateView | null>(null)
  const [hasOverride, setHasOverride] = useState(false)
  const [activeOverride, setActiveOverride] = useState<OverrideView | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [evidence, setEvidence] = useState<string[]>([])
  const [ticks, setTicks] = useState<boolean[]>([])
  const [reason, setReason] = useState("")
  const [overrideCall, setOverrideCall] = useState<LawyerCall | null>(null)
  const [approveCall, setApproveCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !draftId || !auth.uid) return
    let cancelled = false
    const current = { idToken: null, firmId: auth.firmId, uid: auth.uid }
    void (async () => {
      const [draftResult, reportResult] = await Promise.all([
        getFunction(current, "/api/d4/drafting/getDraft", { draftId }),
        getFunction(current, "/api/d4/intelligence/getVerificationReport", { draftId }),
      ])
      if (cancelled) return
      setDraftCall(draftResult)
      setReportCall(reportResult)
      const loaded =
        draftResult.ok && draftResult.body && typeof draftResult.body === "object" ? (draftResult.body as DraftRead) : null
      const typeId = loaded?.documentTypeId
      if (typeof typeId === "string") setDocumentTypeId(typeId)
      setCreatedBy(typeof loaded?.createdBy === "string" ? loaded.createdBy : "")
      setContentEditedBy(typeof loaded?.contentEditedBy === "string" ? loaded.contentEditedBy : "")
      setContentContributorIds(Array.isArray(loaded?.contentContributorIds) ? loaded.contentContributorIds.filter((id) => typeof id === "string") : [])
      const report =
        reportResult.ok && reportResult.body && typeof reportResult.body === "object" ? (reportResult.body as Report) : null
      const gateResult = report?.gateResult ?? null
      setGate(gateResult)
      const loadedOverride = report?.override && typeof report.override === "object" ? report.override : null
      const active =
        loadedOverride &&
        loadedOverride.invalidated !== true &&
        report?.current === true &&
        typeof loadedOverride.overrideId === "string" &&
        loadedOverride.overrideId !== ""
          ? loadedOverride
          : null
      setActiveOverride(active)
      setHasOverride(active !== null)
      setAcknowledged(false)
      const type = typeof typeId === "string" ? getDocumentType(typeId) : null
      const items = type ? reviewChecklistOf(type) : []
      setEvidence(items.map(() => ""))
      const checklist = typeof typeId === "string" ? getChecklistForType(typeId) : { known: false as const }
      const mandatory = checklist.known ? checklist.items.filter((item) => item.mandatory) : []
      setTicks(mandatory.map(() => false))
    })()
    return () => {
      cancelled = true
    }
  }, [signedIn, draftId, auth.uid, auth.firmId])

  const type = documentTypeId ? getDocumentType(documentTypeId) : null
  const reviewItems = type ? reviewChecklistOf(type) : []
  const checklist = documentTypeId ? getChecklistForType(documentTypeId) : { known: false as const }
  const mandatory = checklist.known ? checklist.items.filter((item) => item.mandatory) : []
  const needsOverride = gate?.status !== undefined && gate.status !== "OK" && !hasOverride
  const mustAcknowledge = needsOverride || activeOverride !== null
  const needsSecondPartner =
    signedIn &&
    auth.uid !== "" &&
    (auth.uid === createdBy ||
      (contentEditedBy !== "" && auth.uid === contentEditedBy) ||
      contentContributorIds.includes(auth.uid))
  const approvedId = approveCall ? approvalLockOf(approveCall.body) : null
  const approvedStatus =
    approvedId && approveCall?.body && typeof approveCall.body === "object"
      ? String((approveCall.body as { draft?: { status?: string } }).draft?.status ?? "")
      : ""

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!gate || typeof gate.version !== "number" || typeof gate.resultId !== "string") return
    if (mustAcknowledge && !acknowledged) return
    setBusy(true)
    setOverrideCall(null)
    setApproveCall(null)
    let acknowledgedOverrideId = activeOverride?.overrideId
    if (needsOverride) {
      const overridden = await postFunction(auth, "/api/d4/drafting/overrideGate", {
        draftId,
        version: gate.version,
        resultId: gate.resultId,
        reason: reason.trim(),
      })
      setOverrideCall(overridden)
      const overrideJudged = judgeStep({
        status: overridden.status,
        body: overridden.body,
        identifier: draftIdOf(overridden.body),
      })
      if (overrideJudged.kind === "failure") {
        setBusy(false)
        return
      }
      const recorded =
        overridden.body && typeof overridden.body === "object" && "override" in overridden.body
          ? (overridden.body as { override?: { overrideId?: string } }).override
          : undefined
      acknowledgedOverrideId = typeof recorded?.overrideId === "string" ? recorded.overrideId : undefined
      if (!acknowledgedOverrideId) {
        setBusy(false)
        return
      }
      setHasOverride(true)
    }
    const approved = await postFunction(auth, "/api/d4/drafting/approveDraft", {
      draftId,
      version: gate.version,
      resultId: gate.resultId,
      ...(acknowledgedOverrideId ? { acknowledgedOverrideId } : {}),
      reviewChecklist: reviewItems.map((item, index) => ({ item, evidence: evidence[index] ?? "" })),
      filingProduced: {
        manualTicks: mandatory
          .filter((_, index) => ticks[index])
          .map((item) => ({ itemId: item.id, by: auth.uid, at: new Date().toISOString() })),
      },
    })
    setApproveCall(approved)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Partner approval</h1>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {draftCall &&
      judgeStep({ status: draftCall.status, body: draftCall.body, identifier: documentTypeId ? "draft" : null }).kind ===
        "failure" ? (
        <ApiOutcome
          step="getDraft"
          status={draftCall.status}
          body={draftCall.body}
          identifier={documentTypeId ? "draft" : null}
        />
      ) : null}
      {reportCall &&
      judgeStep({ status: reportCall.status, body: reportCall.body, identifier: gate ? "report" : null }).kind ===
        "failure" ? (
        <ApiOutcome
          step="getVerificationReport"
          status={reportCall.status}
          body={reportCall.body}
          identifier={gate ? "report" : null}
        />
      ) : null}
      {typeof gate?.status === "string" ? (
        <p className="text-sm">
          Gate status <span data-testid="gate-status">{gate.status}</span>
        </p>
      ) : null}
      {gate ? (
        <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
          {reviewItems.map((item, index) => (
            <div key={item} className="flex flex-col gap-1 text-sm">
              <span>{item}</span>
              <textarea
                aria-label="Review evidence"
                className="min-h-16 border px-2 py-1"
                value={evidence[index] ?? ""}
                onChange={(event) => {
                  const next = evidence.slice()
                  next[index] = event.target.value
                  setEvidence(next)
                }}
              />
            </div>
          ))}
          {mandatory.map((item, index) => (
            <div key={item.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                aria-label="Filing item produced"
                checked={ticks[index] ?? false}
                onChange={(event) => {
                  const next = ticks.slice()
                  next[index] = event.target.checked
                  setTicks(next)
                }}
              />
              <span>
                {item.label} ({item.id})
              </span>
            </div>
          ))}
          {activeOverride ? (
            <p className="text-sm" data-testid="active-override">
              Active gate override <span data-testid="active-override-id">{activeOverride.overrideId}</span>
              {activeOverride.by ? ` recorded by ${activeOverride.by}` : ""}. {activeOverride.reason}
            </p>
          ) : null}
          {needsOverride ? (
            <label className="flex flex-col gap-1 text-sm">
              Override reason
              <textarea className="min-h-16 border px-2 py-1" value={reason} onChange={(event) => setReason(event.target.value)} required />
            </label>
          ) : null}
          {mustAcknowledge ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                data-testid="acknowledge-override"
                aria-label="Acknowledge gate override"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                required
              />
              <span>I acknowledge this gate override.</span>
            </label>
          ) : null}
          {needsSecondPartner ? (
            <p className="text-sm" data-testid="second-partner-required">
              A second partner&apos;s approval is required.
            </p>
          ) : null}
          <Button type="submit" disabled={!signedIn || busy || needsSecondPartner || (mustAcknowledge && !acknowledged)}>
            Approve draft
          </Button>
        </form>
      ) : null}
      {overrideCall ? (
        <ApiOutcome step="overrideGate" status={overrideCall.status} body={overrideCall.body} identifier={draftIdOf(overrideCall.body)} />
      ) : null}
      {approveCall ? (
        <ApiOutcome step="approveDraft" status={approveCall.status} body={approveCall.body} identifier={approvedId} />
      ) : null}
      {approvedStatus ? (
        <p className="text-sm">
          Approval status <span data-testid="approval-status">{approvedStatus}</span>
        </p>
      ) : null}
      {approvedId ? (
        <Link href={`/practice/matters/${matterId}/filing?draftId=${encodeURIComponent(draftId)}`}>Create filing package</Link>
      ) : null}
    </main>
  )
}

export default function ApprovePage() {
  const { auth } = useLawyerAuth()
  return <ApproveScreen key={auth.uid || "signed-out"} />
}
