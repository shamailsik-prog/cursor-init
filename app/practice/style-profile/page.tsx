"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Profile = {
  profileId: string
  classification: string
  status: string
  version: number
  sourceDraftCount: number
  partnerRating: number | null
  features: {
    headingOrder: string[]
    lengths: { avgParagraphWords: number; avgSentenceWords: number; paragraphCount: number }
    numbering: { styles: string[] }
    openClose: { openingSlots: string[]; closingSlots: string[] }
  }
}

function asProfile(body: unknown): Profile | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (typeof rec.profileId !== "string") return null
  return rec as unknown as Profile
}

export default function StyleProfilePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [draftIdsRaw, setDraftIdsRaw] = useState("")
  const [scope, setScope] = useState<"firm" | "partner">("firm")
  const [rating, setRating] = useState("5")
  const [closingSlot, setClosingSlot] = useState("respectful_submitted")
  const [busy, setBusy] = useState(false)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [ingestCall, setIngestCall] = useState<LawyerCall | null>(null)
  const [getCall, setGetCall] = useState<LawyerCall | null>(null)
  const [feedbackCall, setFeedbackCall] = useState<LawyerCall | null>(null)

  const draftIds = draftIdsRaw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  async function onIngest(e: FormEvent) {
    e.preventDefault()
    if (!signedIn || draftIds.length === 0) return
    setBusy(true)
    try {
      const next = await postFunction(auth, "/api/d4/style/ingestStyleCorpus", {
        draftIds,
        scope,
        ...(scope === "partner" ? { partnerUserId: auth.uid } : {}),
      })
      setIngestCall(next)
      const parsed = asProfile(next.body)
      if (parsed) setProfile(parsed)
    } finally {
      setBusy(false)
    }
  }

  async function onRefresh() {
    if (!signedIn) return
    setBusy(true)
    try {
      const next = await getFunction(auth, "/api/d4/style/getStyleProfile", {
        scope,
        ...(scope === "partner" ? { partnerUserId: auth.uid } : {}),
      })
      setGetCall(next)
      const parsed = asProfile(next.body)
      if (parsed) setProfile(parsed)
    } finally {
      setBusy(false)
    }
  }

  async function onFeedback(approve: boolean) {
    if (!signedIn || !profile || draftIds.length === 0) return
    setBusy(true)
    try {
      const next = await postFunction(auth, "/api/d4/style/recordDraftFeedback", {
        draftId: draftIds[0],
        profileId: profile.profileId,
        rating: Number(rating),
        preferClosingSlot: closingSlot,
        approveProfile: approve,
      })
      setFeedbackCall(next)
      const body = next.body as { profile?: Profile } | null
      if (body?.profile) setProfile(body.profile)
    } finally {
      setBusy(false)
    }
  }

  const shown = profile

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl" data-testid="style-profile-heading">
        Style profile
      </h1>
      <p className="text-sm text-muted-foreground">
        Build a deterministic firm voice profile from approved drafts only. Stored features are aggregate enums and counts — never client facts.
      </p>
      {ready && !signedIn ? <p className="text-sm">Sign in to manage the style profile.</p> : null}

      <form className="flex flex-col gap-3" onSubmit={(e) => void onIngest(e)}>
        <label className="flex flex-col gap-1 text-sm">
          Approved draft ids (comma or space separated)
          <Input data-testid="style-draft-ids" value={draftIdsRaw} onChange={(e) => setDraftIdsRaw(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Scope
          <select
            className="rounded border px-2 py-1"
            data-testid="style-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value === "partner" ? "partner" : "firm")}
          >
            <option value="firm">Firm</option>
            <option value="partner">Partner (you)</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!signedIn || busy || draftIds.length === 0} data-testid="style-ingest">
            Ingest corpus
          </Button>
          <Button type="button" variant="outline" disabled={!signedIn || busy} onClick={() => void onRefresh()} data-testid="style-refresh">
            Refresh profile
          </Button>
        </div>
      </form>

      {shown ? (
        <div className="flex flex-col gap-3 rounded border p-3 text-sm" data-testid="style-profile-view">
          <p>
            <strong>Profile</strong> {shown.profileId} · v{shown.version} · {shown.status} · {shown.classification}
          </p>
          <p>Sources: {shown.sourceDraftCount} approved draft(s)</p>
          {shown.partnerRating != null ? <p>Partner rating: {shown.partnerRating}/5</p> : null}
          <div>
            <strong>Heading slots</strong>
            <ul className="list-disc pl-5" data-testid="style-headings">
              {shown.features.headingOrder.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
          <p data-testid="style-lengths">
            Lengths: {shown.features.lengths.paragraphCount} paragraphs · avg {shown.features.lengths.avgParagraphWords} words/para · avg{" "}
            {shown.features.lengths.avgSentenceWords} words/sentence
          </p>
          <p data-testid="style-numbering">Numbering: {shown.features.numbering.styles.join(", ") || "—"}</p>
          <p data-testid="style-open-close">
            Open/close slots: {shown.features.openClose.openingSlots.join(", ") || "—"} · {shown.features.openClose.closingSlots.join(", ") || "—"}
          </p>
        </div>
      ) : null}

      {shown ? (
        <section className="flex flex-col gap-2 rounded border p-3">
          <h2 className="font-medium">Partner feedback</h2>
          <Input data-testid="style-rating" value={rating} onChange={(e) => setRating(e.target.value)} placeholder="Rating 1-5" />
          <select
            className="rounded border px-2 py-1 text-sm"
            data-testid="style-closing-slot"
            value={closingSlot}
            onChange={(e) => setClosingSlot(e.target.value)}
          >
            <option value="respectful_submitted">respectful_submitted</option>
            <option value="prayer">prayer</option>
            <option value="verification">verification</option>
            <option value="neutral">neutral</option>
          </select>
          <ServerFeedbackButtons busy={busy} signedIn={signedIn} onFeedback={onFeedback} />
        </section>
      ) : null}

      {ingestCall ? (
        <ApiOutcome step="ingestStyleCorpus" status={ingestCall.status} body={ingestCall.body} identifier={shown?.profileId ?? null} />
      ) : null}
      {getCall ? <ApiOutcome step="getStyleProfile" status={getCall.status} body={getCall.body} identifier={shown?.profileId ?? null} /> : null}
      {feedbackCall ? (
        <ApiOutcome step="recordDraftFeedback" status={feedbackCall.status} body={feedbackCall.body} identifier={shown?.profileId ?? null} />
      ) : null}
    </main>
  )
}

function ServerFeedbackButtons(props: {
  busy: boolean
  signedIn: boolean
  onFeedback: (approve: boolean) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={!props.signedIn || props.busy} onClick={() => props.onFeedback(false)} data-testid="style-save-feedback">
        Save feedback
      </Button>
      <Button type="button" disabled={!props.signedIn || props.busy} onClick={() => props.onFeedback(true)} data-testid="style-approve-profile">
        Approve profile
      </Button>
    </div>
  )
}