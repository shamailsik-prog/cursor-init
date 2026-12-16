"use client"

import { consoleAuthHeaders } from "@/lib/console/auth-headers"
import { callFunctionsApi, type FunctionsCallResult } from "@/lib/console/functions-client"
import { FunctionsApiBaseUrlError } from "@/lib/console/functions-emulator-url"
import { newIdempotencyKey } from "@/lib/console/idempotency"
import { readLiveSession, refreshLiveBearerIfStale } from "@/lib/console/live-session"
import { bindSecondActorApproval } from "@/lib/console/second-actor-client"

export type LawyerAuth = {
  idToken: string | null
  firmId: string
  uid: string
}

export type LawyerCall = {
  ok: boolean
  status: number
  body: unknown
}

export function readCode(body: unknown): string {
  if (!body || typeof body !== "object") return "unspecified"
  const record = body as Record<string, unknown>
  const error = record.error
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return (error as { code: string }).code
  }
  if (typeof record.code === "string" && record.code !== "") return record.code
  if (typeof error === "string" && error !== "") return error
  return "unspecified"
}

function unsigned(): LawyerCall {
  return { ok: false, status: 401, body: { error: { code: "authentication_required" } } }
}

/** Use a refreshed bearer for this uid. A different signed-in uid is refused. */
async function bearerFor(auth: LawyerAuth): Promise<LawyerAuth> {
  await refreshLiveBearerIfStale()
  const live = readLiveSession()
  if (live.uid && auth.uid && live.uid !== auth.uid) {
    return { idToken: null, firmId: "", uid: live.uid }
  }
  if (live.consistent && live.idToken && live.uid && live.uid === auth.uid) {
    return { idToken: live.idToken, firmId: live.firmId || auth.firmId, uid: live.uid }
  }
  return auth
}

function asFailure(err: unknown): LawyerCall {
  const code = err instanceof FunctionsApiBaseUrlError ? "functions_base_url_missing" : "request_failed"
  return { ok: false, status: 0, body: { error: { code } } }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { error: { code: "unreadable_body" } }
  }
}

export async function postFunction(
  auth: LawyerAuth,
  path: string,
  body: Record<string, unknown>,
  idempotencyKey?: string
): Promise<LawyerCall> {
  const current = await bearerFor(auth)
  if (!current.idToken) return unsigned()
  try {
    const result: FunctionsCallResult = await callFunctionsApi(
      { idToken: current.idToken, firmId: current.firmId },
      {
        method: "POST",
        path,
        body,
        ...(idempotencyKey ? { idempotencyKey } : { idempotentAction: {} }),
      }
    )
    return result
  } catch (err) {
    return asFailure(err)
  }
}

export async function getFunction(
  auth: LawyerAuth,
  path: string,
  query: Record<string, string | number | undefined>
): Promise<LawyerCall> {
  const current = await bearerFor(auth)
  if (!current.idToken) return unsigned()
  try {
    return await callFunctionsApi({ idToken: current.idToken, firmId: current.firmId }, { method: "GET", path, query })
  } catch (err) {
    return asFailure(err)
  }
}

export async function postNext(auth: LawyerAuth, path: string, body: Record<string, unknown>): Promise<LawyerCall> {
  const current = await bearerFor(auth)
  if (!current.idToken) return unsigned()
  try {
    const bound = await bindSecondActorApproval(body)
    const key = await newIdempotencyKey()
    const headers = consoleAuthHeaders({ idToken: current.idToken, firmId: current.firmId }, { idempotencyKey: key })
    const response = await fetch(path, { method: "POST", headers, body: JSON.stringify(bound) })
    return { ok: response.ok, status: response.status, body: await readBody(response) }
  } catch (err) {
    const message = err instanceof Error ? err.message : "request_failed"
    const code = message.toLowerCase().includes("cancel") ? "second_actor_cancelled" : "request_failed"
    return { ok: false, status: 0, body: { error: { code } } }
  }
}

export async function fetchNextBytes(
  auth: LawyerAuth,
  path: string
): Promise<{ ok: boolean; status: number; bytes: ArrayBuffer; contentType: string }> {
  const current = await bearerFor(auth)
  if (!current.idToken) return { ok: false, status: 401, bytes: new ArrayBuffer(0), contentType: "" }
  const headers = consoleAuthHeaders({ idToken: current.idToken, firmId: current.firmId }, { json: false })
  const response = await fetch(path, { method: "GET", headers })
  const bytes = response.ok ? await response.arrayBuffer() : new ArrayBuffer(0)
  return { ok: response.ok, status: response.status, bytes, contentType: response.headers.get("content-type") ?? "" }
}

export async function getNext(auth: LawyerAuth, path: string): Promise<LawyerCall> {
  const current = await bearerFor(auth)
  if (!current.idToken) return unsigned()
  try {
    const headers = consoleAuthHeaders({ idToken: current.idToken, firmId: current.firmId }, { json: false })
    const response = await fetch(path, { method: "GET", headers })
    return { ok: response.ok, status: response.status, body: await readBody(response) }
  } catch (err) {
    return asFailure(err)
  }
}
