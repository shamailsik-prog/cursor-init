"use client"

import { Input } from "@/components/ui/input"

import { committeeBrainResultView } from "@/lib/console/committee-brain-matter"

export {
  COMMITTEE_BRAIN_MATTER_MESSAGE,
  committeeBrainConsoleBody,
  committeeBrainMatterGate,
  committeeBrainResultView,
} from "@/lib/console/committee-brain-matter"

type Props = {
  matterId: string
  onMatterIdChange: (value: string) => void
  message: string | null
}

/** Matter the Committee Brain tab sends. The call stays in the parent until one is chosen. */
export function CommitteeBrainMatterField({ matterId, onMatterIdChange, message }: Props) {
  return (
    <div className="space-y-2">
      <label htmlFor="committee-brain-matter" className="text-xs tracking-wide uppercase">
        Matter
      </label>
      <Input
        id="committee-brain-matter"
        className="rounded-none font-mono text-xs"
        value={matterId}
        onChange={(event) => onMatterIdChange(event.target.value)}
        placeholder="Matter id"
        autoComplete="off"
        spellCheck={false}
      />
      {message ? (
        <p role="alert" className="text-destructive text-sm">
          {message}
        </p>
      ) : (
        <p className="text-muted-foreground text-xs">
          Choose the matter this call is for. Nothing is sent until one is chosen.
        </p>
      )}
    </div>
  )
}

/** The Functions 200, or any other body, without reading a missing field. */
export function CommitteeBrainResultPanel({ value }: { value: unknown }) {
  const view = committeeBrainResultView(value)
  return (
    <div className="space-y-3" data-testid="committee-brain-result">
      <p className="text-sm">
        {view.status} · agent {view.agent}
      </p>
      {view.reason ? <p className="text-muted-foreground text-sm">{view.reason}</p> : null}
      {view.classification ? (
        <p className="text-muted-foreground text-xs">Classification: {view.classification}</p>
      ) : null}
      {view.usage ? <p className="text-muted-foreground text-xs">Usage: {view.usage}</p> : null}
      {view.text ? (
        <pre className="bg-muted overflow-auto p-3 text-xs whitespace-pre-wrap">{view.text}</pre>
      ) : null}
      {view.outboundBody !== null ? (
        <>
          <label className="text-xs tracking-wide uppercase">Outbound body (masked)</label>
          <pre className="bg-muted overflow-auto p-3 text-xs whitespace-pre-wrap">{view.outboundBody}</pre>
        </>
      ) : null}
      {view.purpose ? (
        <p className="text-muted-foreground text-xs">Purpose: {view.purpose}.</p>
      ) : null}
    </div>
  )
}
