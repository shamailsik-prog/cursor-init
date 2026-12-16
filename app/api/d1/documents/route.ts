import { createHash, randomUUID } from "node:crypto"
import { NextResponse } from "next/server"
import { docxPlainText, VAULT_PREVIEW_CHARS } from "@/platform/d3/docxText"
import { acceptedVaultVersion, clearedForLabel, safeContentType, versionBelongsToDocument, viewerKind } from "@/platform/d3/vaultModel"
import { readRuntimeDocument } from "@/platform/persistence/runtimeRepositories"
import { parseLimit, parseCursor } from "@/platform/http/pagination"
import { BodySchema, DOCUMENTS_SURFACE } from "./surface"
import { z } from "zod"
import { PublicError } from "@/platform/http/publicError"
import { actionOf, getQuery, refuseUndeclaredBody } from "@/platform/http/surface"
import { withSession, type SessionRouteOptions } from "@/platform/http/withSession"
import { withF02Authority } from "@/platform/authority/f02Gate"
import { F02_DOCUMENTS } from "@/platform/authority/f02Routes"
import { REQUEST_FAILED_CODE, publicErrorMessage } from "@/platform/http/errors"
import { logMappedReason, mappedBody, mapThrown, type MappedClientError } from "@/platform/http/clientErrorPassthrough"
import { DocumentMalformedError } from "@/platform/d1/documentRecord"
import {
  beginIdempotentRequest,
  IdempotencyError,
  requireIdempotencyKey,
} from "@/platform/http/idempotency"
import {
  base64DecodedLength,
  maxUploadBytes,
  maxUploadRequestBytes,
  fingerprintOf,
  parseBody,
  payloadTooLarge,
  readJsonLimited,
} from "@/platform/http/validation"
import { rankOf, rankOfStoredOrMax, type DocumentRecord, type SpineStore } from "@/platform/spine/store"
import { isClassification, type Classification } from "@/platform/p1/types"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import { getRuntimeRepositories, resolvePersistenceMode } from "@/platform/persistence/runtimeRepositories"
import { syncFirmMatters, syncFirmMembers } from "@/platform/persistence/memberSync"
import {
  assertDocumentObjectIngestAllowed,
  getImmutableDocumentObject,
  isSafeDocumentObjectId,
} from "@/platform/documents/documentObjectStore"
import type { SpineRepositories } from "@/platform/persistence/spineRepositories"
import { summarizeOcrJobs, type OcrJobLike } from "@/services/d1-6/ocrStatus"
import { withVaultViewOccurredAt } from "@/services/d3/vaultViewAudit"
import { rollbackDocumentIngest, uploadDocument } from "@/services/d1-6/uploadDocument"
import { canReadDocument, canUseLooseVault, documentBytesGone } from "@/platform/p5/documentAccess"

/**
 * Audit F03: an upload can wait on the document vault for at most DOCUMENT_OBJECT_S3_WORST_CASE_MS
 * (52 s: every S3 call has its own deadline and the ambiguous-PUT settle reads share one budget;
 * platform/documents/documentObjectS3.ts). The platform limit sits above that so the vault's own
 * deadlines, not a platform kill, end a hanging call. A literal: Next reads it statically.
 */
export const maxDuration = 60

type Body = z.infer<typeof BodySchema>

function requireActor(actorId: string, firmId?: string) {
  const store = getRuntimeStore()
  const actor = store.users.get(actorId)
  if (!actor) throw new PublicError("unknown actor")
  if (firmId && actor.firmId !== firmId) throw new PublicError("cross-firm actor denied")
  if (actor.role === "client" || actor.role === "intern" || actor.role === "accounts") {
    throw new PublicError("actor role not allowed for document ingest")
  }
  return actor
}

const DEFAULT_INGEST_CLASSIFICATION: Classification = "privileged"

function mappedResponse(mapped: MappedClientError): NextResponse {
  logMappedReason("documents", mapped)
  return NextResponse.json(mappedBody(mapped), { status: mapped.status })
}

/**
 * Client-sourced ingest channels (L17.3 "default privileged for client-sourced material").
 * Review R1 #9: these are floored at privileged even when the uploader labels them lower.
 * The spec's client portal was dropped in favour of L8.1 WhatsApp self-service and §4 lists no
 * email intake channel, so WhatsApp is the only one today; team_portal is the staff upload
 * portal (L18 §10.1 "Team Upload Portal"). Add any new client-facing channel here.
 */
const CLIENT_SOURCED_CHANNELS: ReadonlySet<string> = new Set(["whatsapp"])

/** max(privileged, matter classification); an unreadable matter label floors at the most restrictive. */
function defaultIngestClassification(matterClassification: unknown): Classification {
  if (matterClassification === undefined) return DEFAULT_INGEST_CLASSIFICATION
  if (!isClassification(matterClassification)) return "privileged-restricted"
  return rankOf(matterClassification) > rankOf(DEFAULT_INGEST_CLASSIFICATION)
    ? matterClassification
    : DEFAULT_INGEST_CLASSIFICATION
}

async function rollbackFailedIngest(
  store: SpineStore,
  repos: SpineRepositories,
  docId: string,
  reused: boolean
): Promise<void> {
  if (reused) return
  await rollbackDocumentIngest(store, docId)
  await repos.documents.delete(docId)
}

function canViewDocument(
  store: SpineStore,
  userId: string,
  doc: Pick<DocumentRecord, "firmId" | "classification" | "matterId">
): boolean {
  const user = store.users.get(userId)
  if (!user) return false
  return canReadDocument(store, user, doc)
}

async function streamDocumentBytes(
  store: SpineStore,
  repos: SpineRepositories,
  doc: DocumentRecord,
  userId: string,
  versionId: string | null,
  clearance: string
): Promise<NextResponse> {
  if (versionId && !isSafeDocumentObjectId(versionId)) {
    return NextResponse.json({ error: "invalid document id" }, { status: 400 })
  }
  if (versionId && !versionBelongsToDocument(versionId, doc.id)) {
    return NextResponse.json({ error: "unknown document" }, { status: 404 })
  }
  let storagePath = doc.storagePath
  let hash = doc.contentHash
  let mime = doc.mimeType
  let bytes: Buffer | null = null
  let auditLabel = doc.classification
  const missing = doc.objectBytesStatus === "missing"
  if (versionId) {
    if (resolvePersistenceMode() !== "firestore") {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    const row = await readRuntimeDocument("document_versions", versionId)
    if (
      !doc.matterId ||
      !row ||
      row.documentId !== doc.id ||
      !acceptedVaultVersion(row, doc.firmId, doc.matterId)
    ) {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    // The version's own label, not the original's. A higher label is absent, matching the rules.
    if (!isClassification(row.classification) || !clearedForLabel(clearance, row.classification)) {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    auditLabel = row.classification
    if (typeof row.contentHash !== "string") {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    hash = row.contentHash
    mime = typeof row.mimeType === "string" ? row.mimeType : "application/octet-stream"
    if (row.storagePath === "inline" && typeof row.contentBase64 === "string") {
      // Inline bytes exist only for the functions emulator. A production row with this path is refused.
      const emulator = process.env.FUNCTIONS_EMULATOR === "true" || Boolean(process.env.FIRESTORE_EMULATOR_HOST)
      if (!emulator) {
        return NextResponse.json({ error: "unknown document" }, { status: 404 })
      }
      const inline = Buffer.from(row.contentBase64, "base64")
      const actual = createHash("sha256").update(doc.firmId).update(inline).digest("hex")
      if (actual !== hash) {
        return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
      }
      bytes = inline
    } else if (typeof row.storagePath !== "string") {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    } else {
      storagePath = row.storagePath
    }
  } else if (missing || !storagePath) {
    return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
  }
  if (!bytes && !storagePath) {
    return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
  }
  if (!bytes) {
    try {
      bytes = await getImmutableDocumentObject(store, doc.firmId, storagePath, hash)
    } catch (err) {
      console.error(
        `[api] document bytes unavailable for ${doc.id}:`,
        err instanceof Error ? `${err.name}: ${err.message}` : "unknown error"
      )
      return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
    }
  }
  if (!bytes) {
    return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
  }
  try {
    const viewedAt = Date.now()
    await repos.audit.append(
      withVaultViewOccurredAt(
        {
          id: `vault_${randomUUID()}`,
          firmId: doc.firmId,
          action: "vault.view",
          actorId: userId,
          target: `documents/${doc.id}`,
          classification: auditLabel,
          reason: versionId ? "version-bytes" : "bytes",
          at: viewedAt,
        },
        resolvePersistenceMode() === "firestore" ? "firestore" : "memory"
      )
    )
  } catch {
    return NextResponse.json({ error: "audit unavailable" }, { status: 503 })
  }
  const type = safeContentType(mime)
  const kind = viewerKind(type)
  let textPreview: string | null = null
  if (kind === "docx") {
    const preview = docxPlainText(bytes)
    textPreview = preview && preview.length > VAULT_PREVIEW_CHARS ? preview.slice(0, VAULT_PREVIEW_CHARS) : preview
  } else if (kind === "text") {
    const text = bytes.toString("utf8")
    textPreview = text.length > VAULT_PREVIEW_CHARS ? text.slice(0, VAULT_PREVIEW_CHARS) : text
  }
  // The authority frame returns JSON. The bytes stay in this response, not on a URL.
  return NextResponse.json(
    {
      contentBase64: bytes.toString("base64"),
      mimeType: type,
      byteSize: bytes.length,
      contentHash: hash,
      ...(textPreview !== null ? { textPreview } : {}),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }
  )
}

export async function GET(request: Request) {
  return withSession(request, handleGetAuthorised, { surface: DOCUMENTS_SURFACE })
}

async function handleGet(request: Request) {
  const store = getRuntimeStore()
  const repos = await getRuntimeRepositories(store)
  const url = new URL(request.url)
  const userId = getQuery(DOCUMENTS_SURFACE, url, "userId")
  const matterId = getQuery(DOCUMENTS_SURFACE, url, "matterId")
  const docId = getQuery(DOCUMENTS_SURFACE, url, "docId")
  const includeContent = getQuery(DOCUMENTS_SURFACE, url, "includeContent")
  const stream = getQuery(DOCUMENTS_SURFACE, url, "stream")
  const versionId = getQuery(DOCUMENTS_SURFACE, url, "versionId")
  const limit = parseLimit(getQuery(DOCUMENTS_SURFACE, url, "limit"))
  const cursor = parseCursor(getQuery(DOCUMENTS_SURFACE, url, "cursor"))

  if (docId && !isSafeDocumentObjectId(docId)) {
    // A slash or ".." is a path, not a document id. Reject it before the repository
    // builds a Firestore reference, which throws and surfaces as 500.
    return NextResponse.json({ error: "invalid document id" }, { status: 400 })
  }

  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 })
  }
  const user = store.users.get(userId)
  if (!user) {
    return NextResponse.json({ error: "unknown user" }, { status: 404 })
  }
  await syncFirmMembers(store, repos, user.firmId)
  // Audit F14 / O-76: the read, the download and the list (with its OCR job counts) are judged at each matter's current label.
  await syncFirmMatters(store, repos, user.firmId)

  if (docId) {
    let stored: Awaited<ReturnType<typeof repos.documents.get>>
    try {
      stored = await repos.documents.get(docId, user.firmId)
    } catch (err) {
      // FA-F13-004 (Codex P1 on #99): a stored row that fails validation denies the read, and this process's cached
      // copy (possibly at a stale, lower label) is dropped, never served in its place.
      if (err instanceof DocumentMalformedError) {
        store.documents.delete(docId)
        return NextResponse.json({ error: "unknown document" }, { status: 404 })
      }
      throw err
    }
    // FA-F13-036: in Firestore mode a null get is authoritative; never serve a stale in-process row.
    if (resolvePersistenceMode() === "firestore" && stored === null) {
      store.documents.delete(docId)
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    const doc = stored ?? store.documents.get(docId) ?? null
    if (!doc || doc.firmId !== user.firmId) {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    // A deleted document, or a document of a deleted or tombstoned matter, is absent.
    // Checked before clearance so a gone row is not reported as an access denial.
    if (documentBytesGone(store, doc)) {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    if (!canViewDocument(store, userId, doc)) {
      return NextResponse.json({ error: "unknown document" }, { status: 404 })
    }
    if (stream === "true") {
      return streamDocumentBytes(store, repos, doc, userId, versionId, user.clearanceLevel)
    }
    if (versionId) {
      return NextResponse.json({ error: "stream=true is required to read a version" }, { status: 400 })
    }
    if (includeContent !== "true") {
      return NextResponse.json({ error: "includeContent=true is required to read object bytes" }, { status: 400 })
    }
    if (!doc.storagePath || doc.objectBytesStatus === "missing") {
      return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
    }
    try {
      const bytes = await getImmutableDocumentObject(store, doc.firmId, doc.storagePath, doc.contentHash)
      return NextResponse.json({
        doc,
        contentBase64: bytes.toString("base64"),
        byteSize: bytes.length,
        contentHash: doc.contentHash,
      })
    } catch (err) {
      // A tampered, missing or unreachable original is an operator event, not only a 500. The
      // vault's errors carry no endpoint text or request headers (DocumentObjectStoreError).
      console.error(
        `[api] document bytes unavailable for ${doc.id}:`,
        err instanceof Error ? `${err.name}: ${err.message}` : "unknown error"
      )
      return NextResponse.json({ error: "document bytes unavailable" }, { status: 500 })
    }
  }

  const firmDocs = await repos.documents.listByFirm(user.firmId)
  const firmJobs = await repos.jobs.listByFirm(user.firmId)
  const ocrByDocument = new Map<string, OcrJobLike[]>()
  for (const job of firmJobs) {
    if (job.jobType !== "ocr") continue
    const rows = ocrByDocument.get(job.documentId) ?? []
    rows.push(job)
    ocrByDocument.set(job.documentId, rows)
  }
  const visible = firmDocs
    .filter((doc) => (matterId ? doc.matterId === matterId : true))
    .filter((doc) => canViewDocument(store, userId, doc))
    .sort((a, b) => a.id.localeCompare(b.id))

  const items = visible.slice(cursor, cursor + limit).map((doc) => {
    const summary = summarizeOcrJobs(ocrByDocument.get(doc.id) ?? [])
    return {
      ...doc,
      ocrJobs: summary.ocrJobs,
      ocrStatus: summary.ocrStatus,
    }
  })
  const nextCursor = cursor + items.length < visible.length ? String(cursor + items.length) : null
  const droppedDocuments = firmDocs.droppedDocuments ?? []
  if (droppedDocuments.length > 0) {
    console.error(
      `[api] documents list for firm ${user.firmId}: dropped ${droppedDocuments.length} malformed row(s):`,
      droppedDocuments
    )
  }

  return NextResponse.json({
    items,
    total: visible.length,
    limit,
    cursor,
    nextCursor,
  })
}

// The boundary reads the (large) upload body once, under the same wire cap as the
// handler. Getters so SIKANDER_MAX_UPLOAD_BYTES is read per request, as the handler does.
const uploadBodyLimits: SessionRouteOptions = {
  get maxBodyBytes() {
    return maxUploadRequestBytes()
  },
  get reportedBodyLimit() {
    return maxUploadBytes()
  },
}

const handleGetAuthorised = withF02Authority(F02_DOCUMENTS, "GET", handleGet)

export async function POST(request: Request) {
  return withSession(request, handlePostAuthorised, { ...uploadBodyLimits, surface: DOCUMENTS_SURFACE })
}

const handlePostAuthorised = withF02Authority(F02_DOCUMENTS, "POST", handlePost)

async function handlePost(request: Request) {
  const store = getRuntimeStore()
  const repos = await getRuntimeRepositories(store)
  let key: string
  try {
    key = requireIdempotencyKey(request)
  } catch (err) {
    const message =
      err instanceof IdempotencyError ? err.message : "Idempotency-Key header required"
    return NextResponse.json({ error: message }, { status: 400 })
  }

  const uploadLimit = maxUploadBytes()
  const raw = await readJsonLimited(request, maxUploadRequestBytes(), uploadLimit)
  if (!raw.ok) return raw.response
  const undeclared = refuseUndeclaredBody(DOCUMENTS_SURFACE, raw.data)
  if (undeclared) return undeclared
  const body = parseBody(BodySchema, raw.data)
  if (!body.ok) return body.response
  const parsed: Body = body.data
  if (base64DecodedLength(parsed.contentBase64) > uploadLimit) {
    return payloadTooLarge(uploadLimit)
  }

  const fingerprint = fingerprintOf({
    route: "/api/d1/documents",
    action: actionOf(DOCUMENTS_SURFACE, parsed),
    body: parsed,
  })
  // Final audit F4: check-and-reserve the key in one synchronous step (no await in between).
  const idem = await beginIdempotentRequest(request, key, fingerprint)
  if (idem.response) return idem.response
  const claim = idem.claim

  try {
    const actor = requireActor(parsed.actorId, parsed.firmId)
    await syncFirmMembers(store, repos, actor.firmId)
    // Audit F14 R2-D1: the matter checks below (member, floor) and the ingest default use its current label.
    await syncFirmMatters(store, repos, actor.firmId)
    const matterId = parsed.matterId ?? null
    const matterForDefault = matterId ? store.matters.get(matterId) : undefined
    // L17.3 Human control: "Initial classification set at ingest (default privileged for
    // client-sourced material)". Material arriving without a label is treated as
    // client-sourced; the default is floored at the matter's classification.
    let classification: Classification =
      parsed.classification ?? defaultIngestClassification(matterForDefault?.classification)
    if (
      CLIENT_SOURCED_CHANNELS.has(parsed.sourceChannel) &&
      rankOf(classification) < rankOf(DEFAULT_INGEST_CLASSIFICATION)
    ) {
      classification = DEFAULT_INGEST_CLASSIFICATION
    }
    if (rankOf(actor.clearanceLevel) < rankOf(classification)) {
      return NextResponse.json(
        { error: "actor clearance is below requested document classification" },
        { status: 403 }
      )
    }
    if (!matterId && !canUseLooseVault(actor)) {
      // E-18: loose vault is clerk/partner with clearance >= confidential (as the rules' authorNew()).
      return NextResponse.json(
        { error: "loose vault is limited to clerk and partner roles with confidential clearance" },
        { status: 403 }
      )
    }
    if (matterId) {
      const matter = store.matters.get(matterId)
      if (!matter) return NextResponse.json({ error: "unknown matter" }, { status: 404 })
      if (matter.firmId !== actor.firmId) {
        return NextResponse.json({ error: "cross-firm matter denied" }, { status: 403 })
      }
      if (!store.members.has(store.memberKey(matterId, actor.id))) {
        return NextResponse.json(
          { error: "actor is not a member of this matter" },
          { status: 403 }
        )
      }
      if (rankOf(classification) < rankOfStoredOrMax(matter.classification)) {
        return NextResponse.json(
          {
            error: "document classification cannot be lower than matter classification",
            code: "classification_below_matter",
            reason: "classification",
          },
          { status: 400 }
        )
      }
    }

    const bytes = Buffer.from(parsed.contentBase64, "base64")
    if (bytes.length === 0) {
      return NextResponse.json({ error: "contentBase64 decodes to empty bytes" }, { status: 400 })
    }
    try {
      assertDocumentObjectIngestAllowed()
    } catch (err) {
      const mapped = mapThrown(err)
      if (mapped) return mappedResponse(mapped)
      throw err
    }
    const write = await uploadDocument(store, {
      firmId: parsed.firmId,
      matterId,
      bytes,
      sourceChannel: parsed.sourceChannel,
      classification,
      idempotencyKey: key,
      callerClearance: actor.clearanceLevel,
      uploadedBy: actor.id,
      mimeType: parsed.mimeType,
    })

    const inMemoryDoc = store.documents.get(write.docId)
    if (!inMemoryDoc) {
      return NextResponse.json({ error: "document write failed" }, { status: 500 })
    }
    let persisted: DocumentRecord | null
    try {
      persisted = await repos.documents.get(write.docId, actor.firmId)
    } catch (err) {
      // FA-F13-037: a malformed stored row after ingest is not absence; drop cache and fail closed.
      if (err instanceof DocumentMalformedError) {
        store.documents.delete(write.docId)
        return NextResponse.json({ error: "document write failed" }, { status: 500 })
      }
      throw err
    }
    if (persisted) {
      await repos.documents.update(write.docId, actor.firmId, {
        contentHash: inMemoryDoc.contentHash,
        classification: inMemoryDoc.classification,
        sourceChannel: inMemoryDoc.sourceChannel,
        matterId: inMemoryDoc.matterId,
        storagePath: inMemoryDoc.storagePath,
        isImmutable: inMemoryDoc.isImmutable,
        byteSize: inMemoryDoc.byteSize,
        mimeType: inMemoryDoc.mimeType,
        objectVersion: inMemoryDoc.objectVersion,
        uploadedBy: inMemoryDoc.uploadedBy,
        objectBytesStatus: inMemoryDoc.objectBytesStatus,
      })
    } else {
      try {
        await repos.documents.create(inMemoryDoc)
      } catch (persistErr) {
        await rollbackFailedIngest(store, repos, write.docId, write.reused)
        throw persistErr
      }
    }
    const jobsForDocument = store.jobs.filter((job) => job.documentId === write.docId)
    try {
      for (const job of jobsForDocument) {
        await repos.jobs.create(job)
      }
    } catch (persistErr) {
      await rollbackFailedIngest(store, repos, write.docId, write.reused)
      throw persistErr
    }
    let doc: DocumentRecord | null
    try {
      doc = (await repos.documents.get(write.docId, actor.firmId)) ?? inMemoryDoc
    } catch (err) {
      // FA-F13-026: never fall back to the in-process row when Firestore refuses the stored shape.
      if (err instanceof DocumentMalformedError) {
        store.documents.delete(write.docId)
        return NextResponse.json({ error: "document write failed" }, { status: 500 })
      }
      throw err
    }
    if (!doc) {
      return NextResponse.json({ error: "document write failed" }, { status: 500 })
    }
    store.audit.push({
      action: "document_ingest",
      actorId: actor.id,
      target: doc.id,
      classification: doc.classification,
      reason: write.reused ? "reused" : "created",
    })

    const payload = {
      action: "ingest",
      doc,
      reused: write.reused,
      ocrJobs: (await repos.jobs.listByDocument(actor.firmId, doc.id)).filter(
        (job) => job.jobType === "ocr"
      )
        .length,
    }
    claim.complete(payload)
    return NextResponse.json({ result: payload, idempotencyKey: key, reused: write.reused })
  } catch (err) {
    const mapped = mapThrown(err)
    if (mapped) return mappedResponse(mapped)
    const message = publicErrorMessage(err, "document ingest failed")
    return NextResponse.json({ error: message, code: REQUEST_FAILED_CODE }, { status: 400 })
  }
}
