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

type CancelledLog = {
  runId: number
  step: string
  status: number
  requestBody: unknown
}

const landedBuffer: CancelledLog[] = []
const cancellationByUid = new Map<string, string>()

function landedOp(log: CancelledLog): string {
  const body = log.requestBody
  const action =
    body && typeof body === "object" && "action" in body && typeof body.action === "string" && body.action
      ? body.action
      : log.step
  return `${action} ${log.status}`
}

/** A call that returned while this step still owned the session. */
export function rememberLandedCall(log: CancelledLog) {
  landedBuffer.push(log)
}

/**
 * The step was cancelled. Remember, for the user who started it, which ops
 * had already landed. Drop those logs from the list the next session renders.
 */
export function noteCancelledStep<T extends CancelledLog>(uid: string, runId: number, logs: T[]): T[] {
  const landed = landedBuffer.filter((log) => log.runId === runId)
  const named = landed.map(landedOp).join(", ")
  const suffix = named ? `: ${named}` : ""
  if (uid) cancellationByUid.set(uid, `Step cancelled: ${landed.length} calls already sent${suffix}`)
  for (let i = landedBuffer.length - 1; i >= 0; i -= 1) {
    if (landedBuffer[i]?.runId === runId) landedBuffer.splice(i, 1)
  }
  return logs.filter((log) => log.runId !== runId)
}

/** Shown only while this uid is the signed-in user. Never for someone else. */
export function cancellationNoticeFor(uid: string): string | null {
  if (!uid) return null
  return cancellationByUid.get(uid) ?? null
}

export function beginStepOwner(slot: { current: StepOwner }): number {
  const runId = slot.current.runId + 1
  landedBuffer.length = 0
  if (live.uid) cancellationByUid.delete(live.uid)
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
