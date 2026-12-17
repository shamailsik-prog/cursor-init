import { randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { HttpError } from "../../http/errors"
import type { FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { higherClassification, isClassification, type Classification } from "@/platform/p1/types"
import { PublicError } from "@/platform/http/publicError"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import {
  parseBrowseQuery,
  parseRelatedQuery,
  parseBookmarkUuid,
  type BookmarkAuthorityRef,
  type LibraryBrowseResult,
  type RelatedJudgmentsResult,
} from "@/services/d5-2/lawLibrary"
import { activeLawLibrarySource } from "@/services/d5-2/lawLibraryCorpus"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { adminDb } from "../../admin"

const badQuery = () => new HttpError(400, "invalid_query")
const notFound = () => new HttpError(404, "not_found")
const corpusDown = () => new HttpError(503, "corpus_unavailable")

function mapLibraryError(err: unknown): never {
  if (err instanceof PublicError) {
    const status = err.status ?? 400
    const code = err.code ?? (status === 404 ? "not_found" : "invalid_query")
    throw new HttpError(status, code)
  }
  if (err instanceof CorpusUnavailableError) throw corpusDown()
  throw err
}

async function librarySource() {
  const store = await getRuntimeStore()
  return activeLawLibrarySource(store)
}

async function runBrowse(clearance: Classification, data: Record<string, unknown>): Promise<LibraryBrowseResult> {
  try {
    return await (await librarySource()).browse(parseBrowseQuery(data), clearance)
  } catch (err) {
    mapLibraryError(err)
  }
}

async function runRelated(clearance: Classification, data: Record<string, unknown>): Promise<RelatedJudgmentsResult> {
  try {
    const parsed = parseRelatedQuery(data)
    const source = await librarySource()
    const exists = await source.sectionExists(parsed.sectionId)
    if (!exists) throw notFound()
    return await source.relatedJudgments(parsed, clearance)
  } catch (err) {
    mapLibraryError(err)
  }
}

export const browseLibraryOp: FirmOperation<LibraryBrowseResult> = {
  auth: "firm",
  kind: "general",
  action: "library.read",
  target: "law_library",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}/law_library`
    audit.classification = "public"
    await requirePermission(caller, "library.read")
    const clearance: Classification = isClassification(caller.clearanceLevel) ? caller.clearanceLevel : "public"
    const result = await runBrowse(clearance, data)
    await audit.allow()
    return result
  },
}

export const getRelatedJudgmentsOp: FirmOperation<RelatedJudgmentsResult> = {
  auth: "firm",
  kind: "general",
  action: "library.read",
  target: "law_library",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}/law_library`
    audit.classification = "public"
    await requirePermission(caller, "library.read")
    const clearance: Classification = isClassification(caller.clearanceLevel) ? caller.clearanceLevel : "public"
    const result = await runRelated(clearance, data)
    await audit.allow()
    return result
  },
}

export type BookmarkBody = { authorityKind: "statute_section" | "citation"; authorityId: string; note?: string }

function parseBookmark(data: Record<string, unknown>): BookmarkBody {
  const authorityKind = data.authorityKind
  if (authorityKind !== "statute_section" && authorityKind !== "citation") throw badQuery()
  const authorityId = parseBookmarkUuid(data.authorityId)
  const note = data.note
  if (note !== undefined && (typeof note !== "string" || note.length > 500)) throw badQuery()
  return { authorityKind, authorityId, note }
}

export const bookmarkAuthorityOp: FirmOperation<{ bookmarkId: string }> = {
  auth: "firm",
  kind: "general",
  action: "library.bookmark",
  target: "law_library",
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `firms/${caller.firmId}/law_library`
    await requirePermission(caller, "library.bookmark")
    const clearance: Classification = isClassification(caller.clearanceLevel) ? caller.clearanceLevel : "public"
    let body: BookmarkBody
    try {
      body = parseBookmark(data)
    } catch (err) {
      if (err instanceof HttpError) throw err
      mapLibraryError(err)
    }
    const ref: BookmarkAuthorityRef = { authorityKind: body.authorityKind, authorityId: body.authorityId, classification: "public" }
    let resolved: BookmarkAuthorityRef
    try {
      resolved = await (await librarySource()).resolveBookmarkAuthority(ref, clearance)
    } catch (err) {
      mapLibraryError(err)
    }
    audit.classification = higherClassification(resolved.classification, "internal")
    const bookmarkId = randomUUID()
    const now = Timestamp.now()
    const classification = higherClassification(resolved.classification, "internal")
    await adminDb().runTransaction(async (tx) => {
      tx.create(adminDb().collection("library_bookmarks").doc(bookmarkId), {
        firmId: caller.firmId,
        userId: caller.uid,
        authorityKind: body.authorityKind,
        authorityId: body.authorityId,
        note: body.note ?? null,
        createdAt: now,
        classification,
      })
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { bookmarkId }
  },
}