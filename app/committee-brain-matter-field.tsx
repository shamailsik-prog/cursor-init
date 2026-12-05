"use client"

import { Input } from "@/components/ui/input"

export {
  COMMITTEE_BRAIN_MATTER_MESSAGE,
  committeeBrainConsoleBody,
  committeeBrainMatterGate,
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
