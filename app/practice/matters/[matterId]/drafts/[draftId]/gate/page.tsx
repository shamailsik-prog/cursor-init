"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, postNext, type LawyerCall } from "@/app/practice/calls"
import { gateBlocked, gateResultIdOf, judgeStep, preflightBlocked, preflightMarker } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type DraftRead = { body?: string; title?: string; version?: number; classification?: string }

function preflightDetail(body: unknown): { ok?: boolean; citationStatus?: string } {
  if (!body || typeof body !== "object") return {}
  const inner = (body as { result?: { result?: { ok?: boolean; citationStatus?: string } } }).result?.result
  return inner ?? {}
}

function GateScreen() {
  const params = useParams<{ matterId: string; draftId: string }>()
  const { matterId, draftId } = params
  const { auth, ready, signedIn } = useLawyerAuth()
  const [draftCall, setDraftCall] = useState<LawyerCall | null>(null)
  const [draft, setDraft] = useState<DraftRead | null>(null)
  const [gate, setGate] = useState<LawyerCall | null>(null)
  const [preflight, setPreflight] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn || !draftId || !auth.uid) return
    let cancelled = false
    void getFunction({ idToken: null, firmId: auth.firmId, uid: auth.uid }, "/api/d4/drafting/getDraft", { draftId }).then(
      (result) => {
        if (cancelled) return
        setDraftCall(result)
        if (result.ok && result.body && typeof result.body === "object") setDraft(result.body as DraftRead)
        else setDraft(null)
      }
    )
    return () => {
      cancelled = true
    }
  }, [signedIn, draftId, auth.uid, auth.firmId])

  const gateBody =
    gate?.body && typeof gate.body === "object"
      ? (gate.body as { status?: string; resultId?: string; version?: number })
      : {}
  const preflightBody = preflight ? preflightDetail(preflight.body) : {}
  const gateId = gate ? gateResultIdOf(gate.body) : null

  async function runGate() {
    if (!draft || typeof draft.version !== "number") return
    setBusy(true)
    setGate(null)
    setPreflight(null)
    const [gated, checked] = await Promise.all([
      postFunction(auth, "/api/d4/intelligence/gateDraft", { draftId, version: draft.version }),
      postNext(auth, "/api/d4/drafts", {
        action: "preflight",
        actorId: auth.uid,
        matterId,
        classification: typeof draft.classification === "string" ? draft.classification : "internal",
        citedJudgmentIds: [],
        temporalCitations: [],
        body: draft.body ?? "",
        title: draft.title ?? "",
      }),
    ])
    setGate(gated)
    setPreflight(checked)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Citation gate</h1>
      <p className="text-sm">gateDraft is the filing gate. Preflight is shown beside it and does not release a draft.</p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {draftCall &&
      judgeStep({
        status: draftCall.status,
        body: draftCall.body,
        identifier: typeof draft?.version === "number" ? "draft" : null,
      }).kind === "failure" ? (
        <ApiOutcome
          step="getDraft"
          status={draftCall.status}
          body={draftCall.body}
          identifier={typeof draft?.version === "number" ? "draft" : null}
        />
      ) : null}
      {typeof draft?.body === "string" ? (
        <p className="text-sm whitespace-pre-wrap" data-testid="draft-body">
          {draft.body}
        </p>
      ) : null}
      <Button type="button" disabled={!signedIn || busy || draft === null} onClick={() => void runGate()}>
        Run citation gate
      </Button>
      {gate ? (
        <ApiOutcome
          step="gateDraft"
          status={gate.status}
          body={gate.body}
          identifier={gateId}
          blocked={gateBlocked(gate.body)}
        />
      ) : null}
      {typeof gateBody.status === "string" ? (
        <p className="text-sm">
          Gate status <span data-testid="gate-status">{gateBody.status}</span>
        </p>
      ) : null}
      {typeof gateBody.resultId === "string" ? (
        <p className="text-sm">
          Result id <span data-testid="gate-result-id">{gateBody.resultId}</span>
        </p>
      ) : null}
      {preflight ? (
        <ApiOutcome
          step="preflight"
          status={preflight.status}
          body={preflight.body}
          identifier={preflightMarker(preflight.body)}
          blocked={preflightBlocked(preflight.body)}
        />
      ) : null}
      {typeof preflightBody.citationStatus === "string" ? (
        <p className="text-sm">
          Preflight citation status <span data-testid="preflight-citation-status">{preflightBody.citationStatus}</span>
        </p>
      ) : null}
      {gate && gateId && judgeStep({ status: gate.status, body: gate.body, identifier: gateId, blocked: gateBlocked(gate.body) }).kind !== "failure" ? (
        <Link href={`/practice/matters/${matterId}/drafts/${draftId}/approve`}>Partner approval</Link>
      ) : null}
    </main>
  )
}

export default function GatePage() {
  const { auth } = useLawyerAuth()
  return <GateScreen key={auth.uid || "signed-out"} />
}
