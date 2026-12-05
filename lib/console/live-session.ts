/**
 * The session a console step may use. An in-flight step reads this at every
 * call. A switch or sign-out publishes a new generation before the next call.
 */

import { executeConsoleApiCall, type ConsoleApiCallResult } from "@/lib/console/execute-console-api-call"
import type { ConsoleApiCallRequest } from "@/lib/console/execute-console-api-call"

export type LiveSessionSnapshot = {
  generation: number
  uid: string
  idToken: string | null
  firmId: string
  consistent: boolean
}

export type StepOwner = {
  generation: number
  uid: string
  runId: number
}

export type GuardedCallLog = {
  id: string
  step: string
  method: "GET" | "POST"
  url: string
  requestBody: unknown
  status: number
  ok: boolean
  responseBody: unknown
  atIso: string
}

const EMPTY_LIVE: LiveSessionSnapshot = {
  generation: 0,
  uid: "",
  idToken: null,
  firmId: "",
  consistent: false,
}

let live: LiveSessionSnapshot = EMPTY_LIVE

export function publishLiveSession(next: LiveSessionSnapshot) {
  live = next
}

export function readLiveSession(): LiveSessionSnapshot {
  return live
}

/** The step started under a session that is no longer the one on screen. */
export class SessionSupersededError extends Error {
  constructor() {
    super("session-superseded")
    this.name = "SessionSupersededError"
  }
}

export function isSessionSuperseded(err: unknown): boolean {
  return err instanceof SessionSupersededError
}

export function assertStepStillOwnsSession(owner: StepOwner) {
  if (
    !live.consistent ||
    live.generation !== owner.generation ||
    live.uid === "" ||
    live.uid !== owner.uid ||
    !live.idToken
  ) {
    throw new SessionSupersededError()
  }
}

export function beginStepOwner(slot: { current: StepOwner }): number {
  const runId = slot.current.runId + 1
  slot.current = { generation: live.generation, uid: live.uid, runId }
  return runId
}

/**
 * Send only when this step still owns the live session. Check again after the
 * response, and skip the log when the session changed while the call was out.
 */
export async function guardedConsoleCall(
  owner: StepOwner,
  options: ConsoleApiCallRequest & { step: string },
  onLog: (log: GuardedCallLog) => void
): Promise<Pick<ConsoleApiCallResult, "ok" | "status" | "body">> {
  assertStepStillOwnsSession(owner)
  const current = readLiveSession()
  const { step: _step, ...request } = options
  const result = await executeConsoleApiCall(
    { idToken: current.idToken, firmId: current.firmId },
    request
  )
  assertStepStillOwnsSession(owner)
  onLog({
    id: crypto.randomUUID(),
    step: options.step,
    method: options.method,
    url: result.url,
    requestBody: options.body ?? null,
    status: result.status,
    ok: result.ok,
    responseBody: result.body,
    atIso: new Date().toISOString(),
  })
  return { ok: result.ok, status: result.status, body: result.body }
}
