"use client"

import { readCode } from "@/app/practice/calls"

export function ApiOutcome({
  step,
  status,
  body,
  blocked = false,
}: {
  step: string
  status: number
  body: unknown
  blocked?: boolean
}) {
  const failed = status < 200 || status >= 300
  const kind = failed ? "failure" : blocked ? "blocked" : "recorded"
  const code = readCode(body)
  const label = failed
    ? `Failed · HTTP ${status} · ${code}`
    : blocked
      ? `Blocked · HTTP ${status}`
      : `Recorded · HTTP ${status}`
  return (
    <section
      data-testid={`outcome-${step}`}
      data-outcome={kind}
      data-http-status={String(status)}
      data-code={failed ? code : ""}
      className={failed || blocked ? "border border-destructive p-3 text-sm" : "border p-3 text-sm"}
    >
      <p className={failed || blocked ? "text-destructive font-medium" : "font-medium"}>{label}</p>
      <pre className="mt-2 max-h-80 overflow-auto text-xs">{JSON.stringify(body, null, 2)}</pre>
    </section>
  )
}
