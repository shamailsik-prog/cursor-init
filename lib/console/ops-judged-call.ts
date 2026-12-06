import { FeatureDisabledError, type ApiCallResult } from "@/app/ops/api-call-helpers"
import { isSessionSuperseded } from "@/lib/console/live-session"
import { judgeOpsLog, type OpsStepJudgement } from "@/lib/console/ops-step-judgement"

type Owner = { runId: number; uid: string; generation: number }
type CallOptions = { step: string; method: "GET" | "POST"; path: string; body?: unknown }
type Items = { current: OpsStepJudgement[] }

export type JudgedLog = {
  id: string
  step: string
  method: "GET" | "POST"
  url: string
  requestBody: unknown
  status: number | string
  ok: boolean
  responseBody: unknown
  atIso: string
  runId: number
  uid: string
  generation: number
}

function timedOut(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("Console call timed out")
}

function remember(items: Items, step: string, status: number, body: unknown) {
  items.current.push(judgeOpsLog({ step, status, responseBody: body }))
}

export function confirmedCall(step: string, result: ApiCallResult): boolean {
  return judgeOpsLog({ step, status: result.status, responseBody: result.body }).success
}

export async function judgedConsoleCall(
  options: CallOptions,
  mark: { settled: boolean } | undefined,
  owner: Owner,
  items: Items,
  bind: () => Promise<unknown>,
  send: (body: unknown) => Promise<ApiCallResult>,
  appendLog: (log: JudgedLog) => void
): Promise<ApiCallResult> {
  try {
    const body = await bind()
    const result = await send(body)
    remember(items, options.step, result.status, result.body)
    if (mark) mark.settled = true
    return result
  } catch (err) {
    if (isSessionSuperseded(err) || timedOut(err)) throw err
    if (err instanceof FeatureDisabledError) {
      const body = { error: "feature_disabled", flag: err.flag }
      appendLog({
        id: crypto.randomUUID(),
        step: options.step,
        method: "POST",
        url: "/api/p5/dual-control",
        requestBody: { preflight: true },
        status: 404,
        ok: false,
        responseBody: body,
        atIso: new Date().toISOString(),
        runId: owner.runId,
        uid: owner.uid,
        generation: owner.generation,
      })
      remember(items, options.step, 404, body)
      if (mark) mark.settled = true
      throw err
    }
    appendLog({
      id: crypto.randomUUID(),
      step: options.step,
      method: options.method,
      url: options.path,
      requestBody: options.body ?? null,
      status: 0,
      ok: false,
      responseBody: { error: { code: "request_failed" } },
      atIso: new Date().toISOString(),
      runId: owner.runId,
      uid: owner.uid,
      generation: owner.generation,
    })
    remember(items, options.step, 0, { error: { code: "request_failed" } })
    if (mark) mark.settled = true
    throw err
  }
}

export function recoverAllowedCall(
  err: unknown,
  step: string,
  mark: { settled: boolean },
  items: Items
): ApiCallResult {
  if (isSessionSuperseded(err) || timedOut(err)) throw err
  if (!mark.settled) remember(items, step, 0, { error: { code: "request_failed" } })
  if (err instanceof FeatureDisabledError) {
    return { ok: false, status: 404, body: { error: "feature_disabled", flag: err.flag } }
  }
  return { ok: false, status: 0, body: { error: err instanceof Error ? err.message : "request_failed" } }
}
