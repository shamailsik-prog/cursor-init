import { NextResponse } from "next/server"
import { parseLimit, parseCursor } from "@/platform/http/pagination"
import { fingerprintOf } from "@/platform/http/validation"
import { COURT_OPS_SURFACE } from "./surface"
import { PublicError } from "@/platform/http/publicError"
import { actionOf, getQuery, isAction, refuseUndeclaredBody } from "@/platform/http/surface"
import { withSession } from "@/platform/http/withSession"
import { withF02Authority } from "@/platform/authority/f02Gate"
import { F02_COURT_OPS } from "@/platform/authority/f02Routes"
import { logMappedReason, mappedBody, mapThrown } from "@/platform/http/clientErrorPassthrough"
import {
  beginIdempotentRequest,
  IdempotencyError,
  requireIdempotencyKey,
} from "@/platform/http/idempotency"
import type { WorkflowStatus } from "@/platform/spine/store"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import { getRuntimeRepositories } from "@/platform/persistence/runtimeRepositories"
import { syncFirmMatters, syncFirmMembers } from "@/platform/persistence/memberSync"
import { buildCourtOpsActivityRow } from "@/platform/persistence/workflowOpsActivity"
import { transitionDocumentWorkflow } from "@/services/d1-7/documentWorkflow"
import { WHATSAPP_GRAMMAR_HELP, handleWhatsApp, whatsAppCommandName } from "@/services/d2-1/whatsapp"
import {
  CORPUS_UNAVAILABLE_CODE,
  CORPUS_UNAVAILABLE_MESSAGE,
  CorpusUnavailableError,
} from "@/services/d5-1/corpusUnavailable"
import {
  acknowledgeCourtOpsItem,
  CourtOpsItemNotFoundError,
  listCourtOpsQueue,
  recordResolvedFollowUp,
  requireCourtOpsActor,
  resolveCourtOpsAckItem,
  courtOpsCanAccessMatter,
  type CourtOpsAckTarget,
} from "@/services/d2-2/courtOps"
import {
  CourtOpsAckRefusedError,
  courtOpsAckId,
  courtOpsAckItemIdProblem,
  isCourtOpsAckQueueType,
} from "@/platform/persistence/courtOpsAcknowledgement"
import { CourtOpsMatterUnboundError } from "@/platform/persistence/courtOpsMatterBinding"
import {
  courtOpsResolveActivityId,
  FOLLOW_UP_NOT_FOUND_BODY,
  FollowUpResolveRefusedError,
} from "@/platform/persistence/courtOpsFollowUpResolve"


type WhatsAppBody = {
  action: "whatsapp_command"
  actorId?: string
  command?: string
}

type AcknowledgeBody = {
  action: "acknowledge_item"
  actorId?: string
  queueType?: "follow_up" | "workflow"
  id?: string
  reason?: string
}

type ResolveFollowUpBody = {
  action: "resolve_follow_up"
  actorId?: string
  followUpId?: string
  reason?: string
}

type ResolveWorkflowBody = {
  action: "resolve_workflow"
  actorId?: string
  documentId?: string
  nextStatus?: WorkflowStatus
  reason?: string
}

type Body = WhatsAppBody | AcknowledgeBody | ResolveFollowUpBody | ResolveWorkflowBody

function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return (
    value === "queued" ||
    value === "processing" ||
    value === "review_required" ||
    value === "complete"
  )
}

async function syncCourtOpsState(
  store: ReturnType<typeof getRuntimeStore>,
  actorId: string
) {
  const repos = await getRuntimeRepositories(store)
  const actor = store.users.get(actorId)
  if (!actor) throw new PublicError("unknown actor")

  const firmDocs = await repos.documents.listByFirm(actor.firmId)
  for (const row of firmDocs) {
    store.documents.set(row.id, row)
  }

  // Audit F14 NEW-1: the shared member sync, which keeps a membership another request caches while this listing is in
  // flight (R5-D1), in place of this route's own copy that dropped every cached membership of the firm first.
  await syncFirmMembers(store, repos, actor.firmId)
  // Audit F14 R2-D1/R2-D2: the queue's matter gate and resolve_workflow's document check read each matter's current label.
  await syncFirmMatters(store, repos, actor.firmId)

  const firmFollowUps = await repos.followUps.listByFirm(actor.firmId)
  const mergedFollowUps = new Map<string, (typeof firmFollowUps)[number]>()
  for (const row of store.followUps) {
    if (row.firmId !== actor.firmId) continue
    mergedFollowUps.set(row.id, row)
  }
  for (const row of firmFollowUps) {
    mergedFollowUps.set(row.id, row)
  }
  store.followUps = [
    ...store.followUps.filter((row) => row.firmId !== actor.firmId),
    ...mergedFollowUps.values(),
  ]

  const firmWorkflow = await repos.workflow.listByFirm(actor.firmId)
  const mergedWorkflow = new Map<string, (typeof firmWorkflow)[number]>()
  for (const [key, row] of store.documentWorkflow.entries()) {
    if (row.firmId !== actor.firmId) continue
    mergedWorkflow.set(key, row)
  }
  for (const row of firmWorkflow) {
    mergedWorkflow.set(row.documentId, row)
  }
  for (const [key, row] of mergedWorkflow.entries()) {
    store.documentWorkflow.set(key, row)
  }

  return repos
}

export async function GET(request: Request) {
  return withSession(request, handleGetAuthorised, { surface: COURT_OPS_SURFACE })
}

async function handleGet(request: Request) {
  const store = getRuntimeStore()
  const url = new URL(request.url)
  const userId = getQuery(COURT_OPS_SURFACE, url, "userId")
  const matterId = getQuery(COURT_OPS_SURFACE, url, "matterId") ?? undefined
  const limit = parseLimit(getQuery(COURT_OPS_SURFACE, url, "limit"))
  const cursor = parseCursor(getQuery(COURT_OPS_SURFACE, url, "cursor"))
  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 })
  }
  try {
    await syncCourtOpsState(store, userId)
    const queue = listCourtOpsQueue(store, userId, { matterId, limit, cursor })
    return NextResponse.json({
      view: "court_ops_queue",
      items: queue.items,
      total: queue.total,
      limit,
      cursor,
      nextCursor: queue.nextCursor,
    })
  } catch (err) {
    const mapped = mapThrown(err)
    if (mapped) {
      logMappedReason("court-ops", mapped)
      return NextResponse.json(mappedBody(mapped), { status: mapped.status })
    }
    console.error("[api] court-ops: internal")
    return NextResponse.json({ error: "internal", code: "internal" }, { status: 500 })
  }
}

const handleGetAuthorised = withF02Authority(F02_COURT_OPS, "GET", handleGet)

export async function POST(request: Request) {
  return withSession(request, handlePostAuthorised, { surface: COURT_OPS_SURFACE })
}

const handlePostAuthorised = withF02Authority(F02_COURT_OPS, "POST", handlePost)

async function handlePost(request: Request) {
  const store = getRuntimeStore()
  let key: string
  try {
    key = requireIdempotencyKey(request)
  } catch (err) {
    const message =
      err instanceof IdempotencyError && err.message === "Idempotency-Key must be UUID v4"
        ? "Idempotency-Key must be UUID v4"
        : "Idempotency-Key header required"
    return NextResponse.json({ error: message }, { status: 400 })
  }

  let parsed: Body
  try {
    parsed = (await request.json()) as Body
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 })
  }
  const undeclared = refuseUndeclaredBody(COURT_OPS_SURFACE, parsed)
  if (undeclared) return undeclared
  if (actionOf(COURT_OPS_SURFACE, parsed) === null) {
    return NextResponse.json({ error: "action is required" }, { status: 400 })
  }

  const fingerprint = fingerprintOf({
    route: "/api/d2/court-ops",
    action: actionOf(COURT_OPS_SURFACE, parsed),
    body: parsed,
  })
  // Final audit F4: check-and-reserve the key in one synchronous step (no await in between).
  const idem = await beginIdempotentRequest(request, key, fingerprint)
  if (idem.response) return idem.response
  const claim = idem.claim

  try {
    if (isAction(COURT_OPS_SURFACE, parsed, "whatsapp_command")) {
      if (!parsed.actorId || !parsed.command) {
        return NextResponse.json({ error: "actorId and command are required" }, { status: 400 })
      }
      await syncCourtOpsState(store, parsed.actorId)
      const command = whatsAppCommandName(parsed.command)
      if (!command) {
        return NextResponse.json({ error: WHATSAPP_GRAMMAR_HELP }, { status: 400 })
      }
      const text = parsed.command.trim()
      if (command === "ops") {
        const queue = listCourtOpsQueue(store, parsed.actorId, {
          limit: 20,
          cursor: 0,
        })
        const payload = {
          action: "whatsapp_command",
          command: text,
          queueCount: queue.total,
          queuePreview: queue.items.slice(0, 5),
        }
        claim.complete(payload)
        return NextResponse.json({ result: payload, idempotencyKey: key, reused: false })
      }
      const result = await handleWhatsApp(store, parsed.actorId, text)
      if (!result.ok) {
        return NextResponse.json({ error: "permission denied", result }, { status: 403 })
      }
      const payload = {
        action: "whatsapp_command",
        command: text,
        result,
      }
      claim.complete(payload)
      return NextResponse.json({ result: payload, idempotencyKey: key, reused: false })
    }

    if (isAction(COURT_OPS_SURFACE, parsed, "acknowledge_item")) {
      if (!parsed.actorId || !parsed.queueType || !parsed.id) {
        return NextResponse.json(
          { error: "actorId, queueType, and id are required" },
          { status: 400 }
        )
      }
      // FA-D4-001-FU1 (spec R2, R3): the queue type and the item id are checked before any read or write.
      if (!isCourtOpsAckQueueType(parsed.queueType)) {
        return NextResponse.json(
          { error: "queueType must be follow_up or workflow", code: "court_ops_queue_type_invalid" },
          { status: 400 }
        )
      }
      const idProblem = courtOpsAckItemIdProblem(parsed.id)
      if (idProblem) {
        return NextResponse.json({ error: idProblem, code: "court_ops_item_id_invalid" }, { status: 400 })
      }
      if (parsed.reason !== undefined && typeof parsed.reason !== "string") {
        return NextResponse.json({ error: "reason must be a string", code: "court_ops_reason_invalid" }, { status: 400 })
      }
      const repos = await syncCourtOpsState(store, parsed.actorId)
      // Spec R4: the item must be the caller firm's and visible to the caller, or 404 with nothing written.
      let target: CourtOpsAckTarget
      try {
        target = resolveCourtOpsAckItem(store, { actorId: parsed.actorId, queueType: parsed.queueType, id: parsed.id })
      } catch (err) {
        if (err instanceof CourtOpsItemNotFoundError) {
          return NextResponse.json({ error: "court ops item not found", code: "court_ops_item_not_found" }, { status: 404 })
        }
        throw err
      }
      const { actor } = target
      const row = buildCourtOpsActivityRow({
        id: courtOpsAckId(actor.firmId, parsed.queueType, parsed.id),
        firmId: actor.firmId,
        action: "court_ops_acknowledge",
        actorId: actor.id,
        classification: "internal",
        matterId: null,
        documentId: target.documentId,
        followUpId: target.followUpId,
        queueType: parsed.queueType,
        status: "acknowledged",
        detail: parsed.reason ?? "acknowledged by operator",
      })
      // Spec R6/R7: ONE transaction (inside this request's F10 fence: claim check, effect marker and F11 outbox entry
      // commit with it) that refuses a row of another firm at the caller's own id. The audit row is pushed only after
      // the commit, so a failed write never leaves an "acknowledged" audit row.
      try {
        await repos.workflowOpsActivity.recordCourtOpsAcknowledgement(actor.firmId, row)
      } catch (err) {
        if (err instanceof CourtOpsAckRefusedError) {
          // Spec R8: a foreign or malformed row at a firm's own id is a planted row or a legacy collision. Ids only.
          console.error("[court-ops] acknowledgement refused", { ackId: err.ackId, reason: err.reason })
          return NextResponse.json(
            { error: "court ops acknowledgement row refused", code: err.code, reason: err.reason },
            { status: 409 }
          )
        }
        if (err instanceof CourtOpsMatterUnboundError) {
          console.error("[court-ops] acknowledgement unbound", { ackId: row.id, reason: err.reason })
          return NextResponse.json(
            { error: "court ops acknowledgement is not bound to its matter", code: err.code, reason: err.reason },
            { status: 409 }
          )
        }
        // Nothing committed (an aborted transaction after the SDK's own bounded retries): the claim is released, so
        // the same Idempotency-Key runs again. A commit whose answer was lost is turned into 409
        // idempotency_effect_committed by the F10 settle (platform/http/idempotency.ts).
        console.error("[court-ops] acknowledgement write failed", { ackId: row.id }, err)
        return NextResponse.json(
          { error: "court ops acknowledgement could not be recorded; retry with the same Idempotency-Key", code: "court_ops_ack_unavailable" },
          { status: 503 }
        )
      }
      acknowledgeCourtOpsItem(store, {
        actorId: parsed.actorId,
        queueType: parsed.queueType,
        id: parsed.id,
        reason: parsed.reason,
      })
      const payload = {
        action: "acknowledge_item",
        queueType: parsed.queueType,
        id: parsed.id,
      }
      claim.complete(payload)
      return NextResponse.json({ result: payload, idempotencyKey: key, reused: false })
    }

    if (isAction(COURT_OPS_SURFACE, parsed, "resolve_follow_up")) {
      if (!parsed.actorId || !parsed.followUpId) {
        return NextResponse.json(
          { error: "actorId and followUpId are required" },
          { status: 400 }
        )
      }
      const repos = await syncCourtOpsState(store, parsed.actorId)
      const actor = requireCourtOpsActor(store, parsed.actorId)
      // A retried transaction must not record the matter decision twice.
      const matterDecisions = new Map<string, boolean>()
      let resolved
      try {
        resolved = await repos.followUps.resolveOpen({
          id: parsed.followUpId,
          firmId: actor.firmId,
          actorId: actor.id,
          resolvedAt: Date.now(),
          reason: parsed.reason,
          matterAllowed: (matterId) => {
            const seen = matterDecisions.get(matterId)
            if (seen !== undefined) return seen
            const allow = courtOpsCanAccessMatter(store, actor.id, matterId)
            matterDecisions.set(matterId, allow)
            return allow
          },
        })
      } catch (err) {
        if (err instanceof FollowUpResolveRefusedError) {
          if (err.reason === "not_found") {
            return NextResponse.json(FOLLOW_UP_NOT_FOUND_BODY, { status: 404 })
          }
          // The follow-up committed earlier and the activity write did not. The same resolver's retry
          // fills that row and answers 200. A different actor, or a row that already has the activity, stays 409.
          if (err.reason === "already_resolved") {
            const stored = await repos.followUps.get(parsed.followUpId, actor.firmId)
            const activityId = courtOpsResolveActivityId(parsed.followUpId)
            const activity = await repos.workflowOpsActivity.get(activityId, actor.firmId)
            if (stored?.status === "resolved" && stored.resolvedBy === actor.id && !activity) {
              await repos.workflowOpsActivity.upsert(
                buildCourtOpsActivityRow({
                  id: activityId,
                  firmId: stored.firmId,
                  action: "court_ops_resolve_follow_up",
                  actorId: actor.id,
                  classification: "internal",
                  matterId: stored.matterId,
                  documentId: null,
                  followUpId: stored.id,
                  queueType: "follow_up",
                  status: "resolved",
                  detail: parsed.reason ?? stored.raw,
                })
              )
              const recovered = { action: "resolve_follow_up", followUpId: parsed.followUpId }
              claim.complete(recovered)
              return NextResponse.json({ result: recovered, idempotencyKey: key, reused: false })
            }
          }
          return NextResponse.json(
            {
              error: err.reason === "already_resolved" ? "follow_up is already resolved" : "follow_up is not resolvable",
              code: err.code,
              reason: err.reason,
            },
            { status: 409 }
          )
        }
        throw err
      }
      // The transaction committed, including the activity row. The detailed audit row is pushed only now.
      recordResolvedFollowUp(store, { actorId: actor.id, followUp: resolved, reason: parsed.reason })
      const payload = { action: "resolve_follow_up", followUpId: parsed.followUpId }
      claim.complete(payload)
      return NextResponse.json({ result: payload, idempotencyKey: key, reused: false })
    }

    if (isAction(COURT_OPS_SURFACE, parsed, "resolve_workflow")) {
      if (!parsed.actorId || !parsed.documentId || !isWorkflowStatus(parsed.nextStatus)) {
        return NextResponse.json(
          { error: "actorId, documentId, and valid nextStatus are required" },
          { status: 400 }
        )
      }
      const repos = await syncCourtOpsState(store, parsed.actorId)
      let row
      try {
        // The same transactional compare-and-swap as assign and review: version,
        // legal status, terminal refusal, classification, tombstone, one event.
        row = await transitionDocumentWorkflow(store, repos, {
          actorId: parsed.actorId,
          documentId: parsed.documentId,
          nextStatus: parsed.nextStatus,
          reason: parsed.reason ?? "court-ops-resolve",
        })
      } catch (err) {
        const mapped = mapThrown(err)
        if (mapped) {
          logMappedReason("court-ops", mapped)
          return NextResponse.json(mappedBody(mapped), { status: mapped.status })
        }
        console.error("[api] court-ops: internal")
        return NextResponse.json({ error: "internal", code: "internal" }, { status: 500 })
      }
      const payload = { action: "resolve_workflow", row }
      claim.complete(payload)
      return NextResponse.json({ result: payload, idempotencyKey: key, reused: false })
    }

    return NextResponse.json({ error: "unknown action" }, { status: 400 })
  } catch (err) {
    // FA-D5-003 (spec R10): research could not read its corpus. A 503, never an empty list; the reason stays in the log.
    // The idempotency claim is not completed, so the same key may retry once the corpus is back.
    if (err instanceof CorpusUnavailableError) {
      return NextResponse.json({ error: CORPUS_UNAVAILABLE_MESSAGE, code: CORPUS_UNAVAILABLE_CODE }, { status: 503 })
    }
    const mapped = mapThrown(err)
    if (mapped) {
      logMappedReason("court-ops", mapped)
      return NextResponse.json(mappedBody(mapped), { status: mapped.status })
    }
    console.error("[api] court-ops: internal")
    return NextResponse.json({ error: "internal", code: "internal" }, { status: 500 })
  }
}
