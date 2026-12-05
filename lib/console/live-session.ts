/**
 * The session a console step may use. An in-flight step reads this at every
 * call. A switch or sign-out publishes a new generation before the next call.
 */

import { bearerNeedsRefresh } from "@/lib/console/bearer-freshness"
import {
  executeConsoleApiCall,
  isConsoleCallTimeout,
  type ConsoleApiCallResult,
} from "@/lib/console/execute-console-api-call"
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
  status: number | string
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

type BearerRefresher = () => Promise<string | null>
let bearerRefresher: BearerRefresher | null = null

/** The signed-in Firebase user refreshes its own token. Tests register a fake. */
export function registerLiveBearerRefresher(next: BearerRefresher | null): void {
  bearerRefresher = next
}

export async function refreshLiveBearer(): Promise<string | null> {
  if (!bearerRefresher) return null
  return bearerRefresher()
}

/** Replace a near-expiry bearer without changing the session generation. */
export async function refreshLiveBearerIfStale(): Promise<void> {
  const current = readLiveSession()
  if (!current.idToken || !bearerNeedsRefresh(current.idToken)) return
  const next = await refreshLiveBearer()
  const after = readLiveSession()
  if (!next || after.generation !== current.generation || after.uid !== current.uid) return
  if (after.idToken !== next) publishLiveSession({ ...after, idToken: next })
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

type TrackedCall = {
  uid: string
  generation: number
  runId: number
  op: string
  /** Null while the response has not been accepted for this session. */
  status: number | null
}

const tracked: TrackedCall[] = []
// In memory for this tab only. Not persisted. The server audit log is the authoritative record.
const cancellationByUid = new Map<string, string>()
const CANCELLATION_AUTHORITY = "The server audit log is the authoritative record."
let nextRunId = 0

export function callOpName(step: string, body: unknown): string {
  if (body && typeof body === "object" && "action" in body && typeof body.action === "string" && body.action) {
    return body.action
  }
  return step
}

function sameStep(call: TrackedCall, key: { uid: string; generation: number; runId: number }) {
  return call.uid === key.uid && call.generation === key.generation && call.runId === key.runId
}

/** A call left the browser. Its outcome is unknown until this step accepts the response. */
export function noteDispatchedCall(owner: StepOwner, op: string) {
  tracked.push({ uid: owner.uid, generation: owner.generation, runId: owner.runId, op, status: null })
}

/** The response came back. Keep it for the uid that sent the call, even if the session has changed. */
export function noteLandedCall(owner: StepOwner, op: string, status: number) {
  const open = tracked.find((call) => sameStep(call, owner) && call.op === op && call.status === null)
  if (open) open.status = status
  else tracked.push({ uid: owner.uid, generation: owner.generation, runId: owner.runId, op, status })
}

/** A call that returned while this step still owned the session. */
export function rememberLandedCall(log: {
  uid: string
  generation: number
  runId: number
  step: string
  status: number
  requestBody: unknown
}) {
  noteLandedCall({ uid: log.uid, generation: log.generation, runId: log.runId }, callOpName(log.step, log.requestBody), log.status)
}

function describeCall(call: TrackedCall): string {
  return call.status === null ? `in flight, outcome unknown: ${call.op}` : `${call.op} ${call.status}`
}

/**
 * The step was cancelled. Remember every call that was dispatched for this
 * uid, generation, and run, including one whose response never came back.
 * Drop those logs from the list the next session renders.
 */
export function logsAfterCancel<T extends { runId: number; uid?: string; generation?: number }>(
  logs: readonly T[],
  owner: { uid: string; generation: number; runId: number }
): T[] {
  return logs.filter((log) => {
    if (log.uid) return !(log.uid === owner.uid && log.generation === owner.generation && log.runId === owner.runId)
    return log.runId !== owner.runId
  })
}

export function noteCancelledStep<T extends { runId: number; uid?: string; generation?: number }>(
  uid: string,
  generation: number,
  runId: number,
  logs: T[]
): T[] {
  const mine = tracked.filter((call) => call.uid === uid && call.generation === generation && call.runId === runId)
  const named = mine.map(describeCall).join(", ")
  const suffix = named ? `: ${named}` : ""
  if (uid) cancellationByUid.set(uid, `Step cancelled: at least ${mine.length} calls sent${suffix}. ${CANCELLATION_AUTHORITY}`)
  for (let i = tracked.length - 1; i >= 0; i -= 1) {
    const call = tracked[i]
    if (call && call.uid === uid && call.generation === generation && call.runId === runId) tracked.splice(i, 1)
  }
  return logsAfterCancel(logs, { uid, generation, runId })
}

/** The latest tracked call, for the dev session bridge. */
export function lastTrackedCall(): { uid: string; generation: number; runId: number } | null {
  const last = tracked[tracked.length - 1]
  if (!last) return null
  return { uid: last.uid, generation: last.generation, runId: last.runId }
}

/** Record one tracked call, for the dev session bridge. */
export function recordTrackedCall(call: { uid: string; generation: number; runId: number; op: string }): void {
  tracked.push({ ...call, status: null })
}

/** Drop this step's calls after it finishes, so they cannot attach to a later notice. */
export function forgetStepCalls(owner: StepOwner) {
  for (let i = tracked.length - 1; i >= 0; i -= 1) {
    const call = tracked[i]
    if (call && sameStep(call, owner)) tracked.splice(i, 1)
  }
}

/** Shown only while this uid is the signed-in user. Never for someone else. */
export function cancellationNoticeFor(uid: string): string | null {
  if (!uid) return null
  return cancellationByUid.get(uid) ?? null
}

export function beginStepOwner(slot: { current: StepOwner }): number {
  const runId = ++nextRunId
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
  options: ConsoleApiCallRequest & { step: string; timeoutMs?: number },
  onLog: (log: GuardedCallLog) => void
): Promise<Pick<ConsoleApiCallResult, "ok" | "status" | "body">> {
  assertStepStillOwnsSession(owner)
  let current = readLiveSession()
  if (current.idToken && bearerNeedsRefresh(current.idToken)) {
    const refreshed = await refreshLiveBearer()
    assertStepStillOwnsSession(owner)
    if (refreshed) {
      const after = readLiveSession()
      if (after.generation === owner.generation && after.uid === owner.uid && after.idToken !== refreshed) {
        publishLiveSession({ ...after, idToken: refreshed })
      }
      current = { ...readLiveSession(), idToken: refreshed }
    }
  }
  const op = callOpName(options.step, options.body)
  noteDispatchedCall(owner, op)
  const { step: _step, timeoutMs, ...request } = options
  let result: ConsoleApiCallResult
  try {
    result = await executeConsoleApiCall(
      { idToken: current.idToken, firmId: current.firmId },
      request,
      { timeoutMs }
    )
  } catch (err) {
    assertStepStillOwnsSession(owner)
    if (isConsoleCallTimeout(err)) {
      onLog({
        id: crypto.randomUUID(),
        step: options.step,
        method: options.method,
        url: options.path,
        requestBody: options.body ?? null,
        status: "outcome unknown (timeout)",
        ok: false,
        responseBody: `${op}: outcome unknown (timeout)`,
        atIso: new Date().toISOString(),
      })
    }
    throw err
  }
  // Record op and status for the uid that sent the call before the stale-session
  // check. onLog still runs only when this step still owns the session.
  noteLandedCall(owner, op, result.status)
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
