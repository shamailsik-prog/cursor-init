/**
 * L11.2 replay revalidation. Re-runs live role, firm, membership, matter deletion
 * and live matter, argument-set, version, corpus citation and record labels.
 * Any refusal is 404.
 *
 * buildStrategy and exportStrategy use idempotency mode `rebuild`, which re-runs
 * the handler on the same key. That handler path calls loadStrategySet and
 * loadRecordSources, so live checks run even when replayLiveCheck is not
 * invoked for a stored body. replayLiveCheck remains registered for any
 * stored-response replay of these routes.
 */

import type { Caller } from "../../p5/auth"
import { HttpError } from "../../http/errors"
import { isSafeDocId } from "../../p5/common"
import { assertActiveTarget, loadRecordSources, loadStrategySet, notFound } from "./access"
import { parseRecordSelections } from "./parse"

export async function assertStrategyReplayLive(caller: Caller, data: unknown): Promise<void> {
  try {
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw notFound()
    const body = data as Record<string, unknown>
    if (!isSafeDocId(body.matterId) || !isSafeDocId(body.setId)) throw notFound()
    await assertActiveTarget(caller, body.matterId)
    await loadStrategySet(caller, body.matterId, body.setId)
    const records = parseRecordSelections(body.recordSources, true)
    if (records.length > 0) await loadRecordSources(caller, body.matterId, records)
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    throw notFound()
  }
}
