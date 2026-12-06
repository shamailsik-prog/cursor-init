/**
 * How /ops decides a step. Success is judgeStep's "recorded": a 2xx whose body
 * is a JSON object that actually carries a result. Every other HTTP outcome
 * stays a distinct non-success state.
 */
import { judgeStep, readErrorCode } from "@/app/practice/outcome"

export type OpsOutcomeState =
  | "success"
  | "not_found"
  | "client_error"
  | "server_error"
  | "network_error"
  | "switched_off"
  | "unconfirmed"

export type OpsBatchState = OpsOutcomeState | "mixed"

export type OpsStepJudgement = {
  state: OpsOutcomeState
  success: boolean
  httpStatus: number
  code: string
  message: string
  step: string
}

function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body)
}

/** A confirmed body is a JSON object with at least one field and no error envelope. */
export function opsBodyIdentifier(body: unknown): string | null {
  if (!isRecord(body)) return null
  const error = body.error
  if (error !== undefined && error !== null && error !== "") return null
  if (Object.keys(body).length === 0) return null
  return "confirmed"
}

function switchedOffFlag(status: number, body: unknown): string | null {
  if (status !== 404 || !isRecord(body)) return null
  if (body.error !== "feature_disabled") return null
  return typeof body.flag === "string" && body.flag.trim() !== "" ? body.flag : "feature flag"
}

function stateForStatus(status: number): OpsOutcomeState {
  if (status === 404) return "not_found"
  if (status >= 400 && status < 500) return "client_error"
  if (status >= 500 && status < 600) return "server_error"
  return "unconfirmed"
}

const STATE_LABEL: Record<OpsOutcomeState, string> = {
  success: "Recorded",
  not_found: "Not found",
  client_error: "Client error",
  server_error: "Server error",
  network_error: "Network error",
  switched_off: "Switched off",
  unconfirmed: "Unconfirmed",
}

export function judgeOpsCall(input: { step: string; status: number; body: unknown }): OpsStepJudgement {
  const status = Number.isFinite(input.status) ? input.status : 0
  const flag = switchedOffFlag(status, input.body)
  if (flag) {
    judgeStep({ status, body: input.body, identifier: null })
    return {
      state: "switched_off",
      success: false,
      httpStatus: status,
      code: "feature_disabled",
      step: input.step,
      message: `${input.step}: Switched off · ${flag} is off · HTTP ${status}`,
    }
  }
  if (status === 0) {
    const judged = judgeStep({ status: 0, body: input.body, identifier: null })
    const code = judged.code === "unspecified" ? "request_failed" : judged.code
    return {
      state: "network_error",
      success: false,
      httpStatus: 0,
      code,
      step: input.step,
      message: `${input.step}: Network error · the request did not receive an HTTP response`,
    }
  }
  const identifier = status >= 200 && status < 300 ? opsBodyIdentifier(input.body) : null
  const judged = judgeStep({ status, body: input.body, identifier })
  if (judged.kind === "recorded") {
    return {
      state: "success",
      success: true,
      httpStatus: status,
      code: "",
      step: input.step,
      message: `${input.step}: Recorded · HTTP ${status}`,
    }
  }
  const state = status >= 200 && status < 300 ? "unconfirmed" : stateForStatus(status)
  const code = judged.code === "unspecified" ? readErrorCode(input.body) : judged.code
  const codeSuffix = code !== "" && code !== "unspecified" ? ` · ${code}` : ""
  return {
    state,
    success: false,
    httpStatus: status,
    code,
    step: input.step,
    message: `${input.step}: ${STATE_LABEL[state]} · HTTP ${status}${codeSuffix}`,
  }
}

const COUNT_ORDER = [
  "success",
  "not_found",
  "client_error",
  "server_error",
  "network_error",
  "switched_off",
  "unconfirmed",
] as const

const COUNT_LABEL: Record<(typeof COUNT_ORDER)[number], string> = {
  success: "succeeded",
  not_found: "not found",
  client_error: "client error",
  server_error: "server error",
  network_error: "network error",
  switched_off: "switched off",
  unconfirmed: "unconfirmed",
}

export function outcomeForStep(name: string, items: OpsStepJudgement[]): {
  state: OpsBatchState
  message: string
  summary: string
  items: OpsStepJudgement[]
} {
  if (items.length > 1) {
    const summary = summariseOpsItems(items)
    return {
      state: summary.state,
      message: summary.state === "success" ? name : summary.text,
      summary: summary.text,
      items,
    }
  }
  const only = items[0]
  if (only && !only.success) return { state: only.state, message: only.message, summary: "", items }
  return { state: "success", message: name, summary: "", items }
}

export function judgeOpsLog(log: { step: string; status: number | string; responseBody: unknown }): OpsStepJudgement {
  if (typeof log.status !== "number") {
    return {
      ...judgeOpsCall({ step: log.step, status: 0, body: log.responseBody }),
      message: `${log.step}: Network error · ${log.status}`,
    }
  }
  return judgeOpsCall({ step: log.step, status: log.status, body: log.responseBody })
}

export function summariseOpsItems(items: OpsStepJudgement[]): { state: OpsBatchState; text: string } {
  const counts = Object.fromEntries(COUNT_ORDER.map((key) => [key, 0])) as Record<(typeof COUNT_ORDER)[number], number>
  for (const item of items) counts[item.state] += 1
  const text = COUNT_ORDER.map((key) => `${counts[key]} ${COUNT_LABEL[key]}`).join(", ")
  const failures = COUNT_ORDER.filter((key) => key !== "success" && counts[key] > 0)
  const state: OpsBatchState = failures.length === 0 ? "success" : failures.length === 1 ? failures[0] : "mixed"
  return { state, text }
}
