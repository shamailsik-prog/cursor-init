import { judgeOpsLog, type OpsBatchState, type OpsStepJudgement } from "@/lib/console/ops-step-judgement"
import { Badge } from "@/components/ui/badge"

export type OpsShownOutcome = {
  state: OpsBatchState
  message: string
  summary: string
  items: OpsStepJudgement[]
}

function outcomeClass(state: OpsBatchState): string {
  if (state === "success") return "text-sm text-emerald-700"
  if (state === "switched_off") return "text-sm text-amber-900"
  if (state === "not_found") return "text-sm text-orange-800"
  if (state === "network_error") return "text-sm text-sky-900"
  if (state === "server_error") return "text-sm font-medium text-destructive"
  return "text-sm text-destructive"
}

export function OpsStepOutcome({ outcome }: { outcome: OpsShownOutcome | null }) {
  if (!outcome) return null
  return (
    <div data-testid="ops-step-outcome" data-outcome={outcome.state} className={outcomeClass(outcome.state)}>
      <p>{outcome.message}</p>
      {outcome.items.length > 1 ? (
        <>
          <ul className="mt-2 space-y-1">
            {outcome.items.map((item, index) => (
              <li key={`${item.step}-${index}`} data-testid="ops-batch-item" data-outcome={item.state}>
                {item.message}
              </li>
            ))}
          </ul>
          <p data-testid="ops-batch-summary" className="mt-2">{outcome.summary}</p>
        </>
      ) : null}
    </div>
  )
}

export function OpsLogBadge({ log }: { log: { step: string; status: number | string; responseBody: unknown } }) {
  const judged = judgeOpsLog(log)
  return (
    <Badge
      className="rounded-none"
      variant={judged.success ? "default" : "destructive"}
      data-testid="ops-log-outcome"
      data-outcome={judged.state}
      data-http-status={String(log.status)}
    >
      {judged.success ? "Recorded" : judged.state} {log.status}
    </Badge>
  )
}
