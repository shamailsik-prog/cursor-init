"use client"

import { judgeStep } from "@/app/practice/outcome"

export function ApiOutcome({
  step,
  status,
  body,
  identifier,
  blocked = false,
  missing = false,
}: {
  step: string
  status: number
  body: unknown
  identifier: string | null
  blocked?: boolean
  missing?: boolean
}) {
  const judged = judgeStep({ status, body, identifier, blocked, missing })
  const failed = judged.kind === "failure"
  const held = judged.kind === "blocked" || judged.kind === "missing"
  return (
    <section
      data-testid={`outcome-${step}`}
      data-outcome={judged.kind}
      data-http-status={String(status)}
      data-code={failed ? judged.code : ""}
      className={failed || held ? "border border-destructive p-3 text-sm" : "border p-3 text-sm"}
    >
      <p className={failed || held ? "text-destructive font-medium" : "font-medium"}>{judged.summary}</p>
    </section>
  )
}
