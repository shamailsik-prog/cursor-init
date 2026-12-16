import { randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { HttpError } from "../../http/errors"
import type { FirmOperation } from "../../p5/common"
import { requirePermission } from "../../p5/permission"
import { isClassification, type Classification } from "@/platform/p1/types"
import { getRuntimeStore } from "@/platform/spine/runtimeStore"
import {
  parseBrowseQuery,
  parseRelatedQuery,
  type LibraryBrowseResult,
  type RelatedJudgmentsResult,
} from "@/services/d5-2/lawLibrary"
import { activeLawLibrarySource } from "@/services/d5-2/lawLibraryCorpus"
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { adminDb } from "../../admin"

const badQuery = () => new HttpError(400, "invalid_query")
const corpusDown = () => new HttpError(503, "corpus_unavailable")

async function librarySource() {
  const store = await getRuntimeStore()
  return activeLawLibrarySource(store)
}

async function runBrowse(clearance: Classification, data: Record<string, unknown>): Promise<LibraryBrowseResult> {
  try {
    return await (await librarySource()).browse(parseBrowseQuery(data), clearance)
  } catch (err) {
    if (err instanceof CorpusUnavailableError) throw corpusDown()
    throw err
  }
}

async function runRelated(clearance: Classification, data: Record<string, unknown>): Promise<RelatedJudgmentsResult> {
  try {
    return await (await librarySource()).relatedJudgments(parseRelatedQuery(data), clearance)
  } catch (err) {
    if (err instanceof CorpusUnavailableError) throw corpusDown()
    throw err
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
  const authorityId = data.authorityId
  if (typeof authorityId !== "string" || authorityId.length < 1 || authorityId.length > 120) throw badQuery()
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
    audit.classification = "internal"
    await requirePermission(caller, "library.bookmark")
    const body = parseBookmark(data)
    const bookmarkId = randomUUID()
    const now = Timestamp.now()
    await adminDb()
      .collection("library_bookmarks")
      .doc(bookmarkId)
      .create({
        firmId: caller.firmId,
        userId: caller.uid,
        authorityKind: body.authorityKind,
        authorityId: body.authorityId,
        note: body.note ?? null,
        createdAt: now,
        classification: "internal",
      })
    await audit.allow()
    return { bookmarkId }
  },
}