/**
 * L2.2 Associate Roster HTTP operations.
 * Markings are stored in associate_roster_marks, keyed by firm and matter.
 * The sheet is generated from those marks and court_appearances already stored in the app.
 * Download only. No SMS, WhatsApp, scraper, or court dispatch. No model call.
 */
import { randomUUID } from "node:crypto"
import { FieldValue, Timestamp, type Query, type QueryDocumentSnapshot, type Transaction } from "firebase-admin/firestore"
import { COURT_APPEARANCES_COLLECTION } from "@/lib/court-presence/collections"
import { pktDayEndMs, pktDayStartMs } from "@/lib/court-presence/time"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Classification } from "@/platform/p1/types"
import type { Caller } from "../../p5/auth"
import type { Data, FirmOperation } from "../../p5/common"
import { exportBytes, type ExportFormat } from "../../d4/contractMaker/exportBinary"
import { requirePermission } from "../../p5/permission"
import {
  advocateCleared,
  appearanceLabel,
  bad,
  badQuery,
  labelled,
  markId,
  maxClassification,
  neverLower,
  notFound,
  parseId,
  parseRole,
  requirePartnerMark,
  requireReadableMatter,
  storedMarkLabel,
  withinClearance,
} from "./access"
import { buildRoster, dayKeyOfAppearance, parseRange, sheetText, type SheetAppearance, type SheetMark } from "./sheet"
import { ASSOCIATE_ROSTER_CHANGES, ASSOCIATE_ROSTER_MARKS, ROSTER_BANNER } from "./types"

const FETCH_FIELDS = ["url", "href", "sourceUrl", "fetchUrl", "pageUrl", "remoteUrl"] as const
const MAX_MARKS = 400
const MAX_APPEARANCES = 500
const MAX_HISTORY = 200
const PAGE = 100

const marks = () => adminDb().collection(ASSOCIATE_ROSTER_MARKS)
const changes = () => adminDb().collection(ASSOCIATE_ROSTER_CHANGES)

function refuseFetch(data: Data): void {
  for (const key of FETCH_FIELDS) {
    if (data[key] !== undefined && data[key] !== null && data[key] !== "") throw badQuery()
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

async function matterTitle(matterId: string): Promise<string> {
  const row = (await adminDb().collection("matters").doc(matterId).get()).data()
  return row && typeof row.title === "string" ? row.title : ""
}

/** Walk a query in pages. The visitor returns true to stop once one extra visible row is known. */
async function forEachDoc(base: Query, visit: (doc: QueryDocumentSnapshot) => Promise<boolean>): Promise<void> {
  let cursor: QueryDocumentSnapshot | undefined
  for (;;) {
    let page = base.limit(PAGE)
    if (cursor) page = page.startAfter(cursor)
    const snap = await page.get()
    if (snap.empty) return
    for (const doc of snap.docs) {
      if (await visit(doc)) return
    }
    if (snap.size < PAGE) return
    cursor = snap.docs[snap.docs.length - 1]
  }
}

export async function loadVisibleSheet(caller: Caller, from: string, to: string, groupBy: "court" | "associate") {
  const sheetMarks: SheetMark[] = []
  const labelCache = new Map<string, Classification | null>()
  let marksTruncated = false
  await forEachDoc(marks().where("firmId", "==", caller.firmId), async (doc) => {
    const row = doc.data()
    if (row.firmId !== caller.firmId) return false
    if (typeof row.matterId !== "string" || typeof row.advocateId !== "string") return false
    const stored = storedMarkLabel(row)
    if (stored === null) return false
    let live = labelCache.get(row.matterId)
    if (live === undefined) {
      try {
        live = await requireReadableMatter(caller, row.matterId)
      } catch (err) {
        if (err instanceof HttpError && err.status === 503) throw err
        live = null
      }
      labelCache.set(row.matterId, live)
    }
    if (live === null) return false
    const effective = maxClassification(stored, live)
    if (!withinClearance(effective, caller.clearanceLevel)) return false
    if (typeof row.initials !== "string" || row.initials === "") return false
    if (sheetMarks.length >= MAX_MARKS) {
      marksTruncated = true
      return true
    }
    sheetMarks.push({
      matterId: row.matterId,
      advocateId: row.advocateId,
      initials: row.initials,
      role: String(row.role),
      classification: effective,
      title: await matterTitle(row.matterId),
    })
    return false
  })

  const start = Timestamp.fromMillis(pktDayStartMs(from))
  const end = Timestamp.fromMillis(pktDayEndMs(to))
  const appearances: SheetAppearance[] = []
  const markedMatters = new Set(sheetMarks.map((mark) => mark.matterId))
  let appearancesTruncated = false
  await forEachDoc(
    adminDb()
      .collection(COURT_APPEARANCES_COLLECTION)
      .where("firmId", "==", caller.firmId)
      .where("scheduledAt", ">=", start)
      .where("scheduledAt", "<", end)
      .orderBy("scheduledAt", "asc"),
    async (doc) => {
      const row = doc.data()
      if (row.firmId !== caller.firmId || typeof row.matterId !== "string") return false
      if (!markedMatters.has(row.matterId)) return false
      const label = appearanceLabel(row)
      if (label === null) return false
      const live = labelCache.get(row.matterId)
      if (!live) return false
      const effective = maxClassification(label, live)
      if (!withinClearance(effective, caller.clearanceLevel)) return false
      const scheduledMs = row.scheduledAt instanceof Timestamp ? row.scheduledAt.toMillis() : NaN
      const dayKey = dayKeyOfAppearance(scheduledMs, row.dayKey)
      if (dayKey === null) return false
      if (appearances.length >= MAX_APPEARANCES) {
        appearancesTruncated = true
        return true
      }
      const courtKey = typeof row.courtKey === "string" ? row.courtKey : ""
      const court = typeof row.court === "string" ? row.court : ""
      appearances.push({
        appearanceId: doc.id,
        matterId: row.matterId,
        courtKey,
        court,
        dayKey,
        scheduledAt: iso(scheduledMs),
        scheduledMs,
        classification: effective,
        briefHolderId: typeof row.briefHolderId === "string" ? row.briefHolderId : "",
      })
      return false
    }
  )

  return { ...buildRoster({ from, to, marks: sheetMarks, appearances, groupBy }), truncated: marksTruncated || appearancesTruncated }
}

async function writeChange(
  tx: Transaction,
  caller: Caller,
  input: {
    kind: "mark" | "unmark" | "reassign"
    matterId: string
    advocateId: string
    fromAdvocateId: string | null
    initials: string
    role: string
    classification: string
  }
): Promise<string> {
  const changeId = randomUUID()
  tx.create(changes().doc(changeId), {
    firmId: caller.firmId,
    matterId: input.matterId,
    kind: input.kind,
    status: "recorded",
    advocateId: input.advocateId,
    fromAdvocateId: input.fromAdvocateId,
    initials: input.initials,
    role: input.role,
    classification: input.classification,
    actorId: caller.uid,
    createdAt: FieldValue.serverTimestamp(),
    immutable: true,
  })
  return changeId
}

export const markAssociateOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const matterId = parseId(data.matterId)
    const advocateId = parseId(data.advocateId)
    const role = parseRole(data.role)
    const matterLabel = await requirePartnerMark(caller, matterId)
    const advocate = await advocateCleared(caller, advocateId, matterId, matterLabel)
    if (data.initials !== undefined && data.initials !== advocate.initials) throw bad()
    const classification = matterLabel
    audit.classification = classification
    const id = markId(caller.firmId, matterId, advocateId)
    audit.target = `${ASSOCIATE_ROSTER_MARKS}/${id}`
    const ref = marks().doc(id)
    let changeId = ""
    await adminDb().runTransaction(async (tx) => {
      const existing = (await tx.get(ref)).data()
      if (existing) throw new HttpError(409, "already_marked")
      await audit.stage(tx, "allow", "ok")
      tx.create(ref, {
        firmId: caller.firmId,
        matterId,
        advocateId,
        initials: advocate.initials,
        role,
        status: "active",
        classification,
        markedBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
      changeId = await writeChange(tx, caller, {
        kind: "mark",
        matterId,
        advocateId,
        fromAdvocateId: null,
        initials: advocate.initials,
        role,
        classification,
      })
    })
    return { markId: id, matterId, advocateId, initials: advocate.initials, role, classification, changeId }
  },
}

export const unmarkAssociateOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const matterId = parseId(data.matterId)
    const advocateId = parseId(data.advocateId)
    const matterLabel = await requirePartnerMark(caller, matterId)
    const id = markId(caller.firmId, matterId, advocateId)
    const ref = marks().doc(id)
    audit.target = `${ASSOCIATE_ROSTER_MARKS}/${id}`
    let changeId = ""
    let classification = matterLabel
    await adminDb().runTransaction(async (tx) => {
      const existing = (await tx.get(ref)).data()
      if (!existing || existing.firmId !== caller.firmId || existing.matterId !== matterId) throw notFound()
      const stored = storedMarkLabel(existing)
      if (stored === null) throw notFound()
      classification = neverLower(stored, matterLabel)
      if (!withinClearance(classification, caller.clearanceLevel)) throw notFound()
      audit.classification = classification
      await audit.stage(tx, "allow", "ok")
      tx.delete(ref)
      changeId = await writeChange(tx, caller, {
        kind: "unmark",
        matterId,
        advocateId,
        fromAdvocateId: advocateId,
        initials: typeof existing.initials === "string" ? existing.initials : "",
        role: String(existing.role),
        classification,
      })
    })
    return { markId: id, matterId, advocateId, classification, changeId }
  },
}

export const reassignAssociateOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    const matterId = parseId(data.matterId)
    const fromAdvocateId = parseId(data.fromAdvocateId)
    const toAdvocateId = parseId(data.toAdvocateId)
    if (fromAdvocateId === toAdvocateId) throw bad()
    const role = parseRole(data.role)
    const matterLabel = await requirePartnerMark(caller, matterId)
    const advocate = await advocateCleared(caller, toAdvocateId, matterId, matterLabel)
    const fromRef = marks().doc(markId(caller.firmId, matterId, fromAdvocateId))
    const toRef = marks().doc(markId(caller.firmId, matterId, toAdvocateId))
    audit.target = `${ASSOCIATE_ROSTER_MARKS}/${toRef.id}`
    let changeId = ""
    let classification = matterLabel
    await adminDb().runTransaction(async (tx) => {
      const fromRow = (await tx.get(fromRef)).data()
      const toRow = (await tx.get(toRef)).data()
      if (!fromRow || fromRow.firmId !== caller.firmId || fromRow.matterId !== matterId) throw notFound()
      if (toRow) throw new HttpError(409, "already_marked")
      const stored = storedMarkLabel(fromRow)
      if (stored === null) throw notFound()
      classification = neverLower(stored, matterLabel)
      if (!withinClearance(classification, caller.clearanceLevel)) throw notFound()
      audit.classification = classification
      await audit.stage(tx, "allow", "ok")
      tx.delete(fromRef)
      tx.create(toRef, {
        firmId: caller.firmId,
        matterId,
        advocateId: toAdvocateId,
        initials: advocate.initials,
        role,
        status: "active",
        classification,
        markedBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
      changeId = await writeChange(tx, caller, {
        kind: "reassign",
        matterId,
        advocateId: toAdvocateId,
        fromAdvocateId,
        initials: advocate.initials,
        role,
        classification,
      })
    })
    return {
      matterId,
      fromAdvocateId,
      advocateId: toAdvocateId,
      initials: advocate.initials,
      role,
      classification,
      changeId,
    }
  },
}

function groupOf(value: unknown, fallback: "court" | "associate"): "court" | "associate" {
  if (value === undefined || value === null || value === "") return fallback
  if (value === "court" || value === "associate") return value
  throw badQuery()
}

async function rosterRead(caller: Caller, data: Data, groupBy: "court" | "associate", auditClassification: { classification: string }) {
  refuseFetch(data)
  const range = parseRange(data.from, data.to)
  const sheet = await loadVisibleSheet(caller, range.from, range.to, groupOf(data.groupBy, groupBy))
  auditClassification.classification = labelled(sheet.classification) ?? "internal"
  return sheet
}

export const getRosterByCourtOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requirePermissionRead(caller)
    const sheet = await rosterRead(caller, data, "court", audit)
    await audit.allow()
    return sheet
  },
}

export const getRosterByAssociateOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    await requirePermissionRead(caller)
    const sheet = await rosterRead(caller, data, "associate", audit)
    await audit.allow()
    return sheet
  },
}

async function requirePermissionRead(caller: Caller): Promise<void> {
  try {
    await requirePermission(caller, "court.appearance.read")
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) throw err
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) throw notFound()
    throw err
  }
}

export const getRosterHistoryOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: ASSOCIATE_ROSTER_CHANGES,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requirePermissionRead(caller)
    const matterId = data.matterId === undefined || data.matterId === "" ? null : parseId(data.matterId)
    if (matterId) await requireReadableMatter(caller, matterId)
    const items: Array<{
      changeId: string
      matterId: string
      kind: string
      advocateId: string
      fromAdvocateId: string | null
      initials: string
      role: string
      classification: Classification
      actorId: string
    }> = []
    let truncated = false
    const historyQuery = matterId ? changes().where("matterId", "==", matterId) : changes().where("firmId", "==", caller.firmId)
    await forEachDoc(historyQuery, async (doc) => {
      const row = doc.data()
      if (row.firmId !== caller.firmId || typeof row.matterId !== "string") return false
      if (row.kind !== "mark" && row.kind !== "unmark" && row.kind !== "reassign") return false
      if (row.status !== "recorded") return false
      const stored = labelled(row.classification)
      if (stored === null) return false
      let live: Classification
      try {
        live = await requireReadableMatter(caller, row.matterId)
      } catch (err) {
        if (err instanceof HttpError && err.status === 503) throw err
        return false
      }
      const effective = maxClassification(stored, live)
      if (!withinClearance(effective, caller.clearanceLevel)) return false
      if (items.length >= MAX_HISTORY) {
        truncated = true
        return true
      }
      items.push({
        changeId: doc.id,
        matterId: row.matterId,
        kind: row.kind,
        advocateId: typeof row.advocateId === "string" ? row.advocateId : "",
        fromAdvocateId: typeof row.fromAdvocateId === "string" ? row.fromAdvocateId : null,
        initials: typeof row.initials === "string" ? row.initials : "",
        role: typeof row.role === "string" ? row.role : "",
        classification: effective,
        actorId: typeof row.actorId === "string" ? row.actorId : "",
      })
      return false
    })
    audit.classification = items[0]?.classification ?? "internal"
    await audit.allow()
    return { banner: ROSTER_BANNER, items, truncated }
  },
}

export const exportRosterSheetOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: ASSOCIATE_ROSTER_MARKS,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    refuseFetch(data)
    await requirePermissionRead(caller)
    const formatRaw = data.format
    if (formatRaw !== "docx" && formatRaw !== "pdf") throw new HttpError(400, "invalid_format")
    const format: ExportFormat = formatRaw
    const range = parseRange(data.from, data.to)
    const groupBy = groupOf(data.groupBy, "court")
    const sheet = await loadVisibleSheet(caller, range.from, range.to, groupBy)
    const sheetLabel = labelled(sheet.classification) ?? "internal"
    audit.classification = sheetLabel === "public" ? "internal" : sheetLabel
    const title = `Associate roster ${range.from} to ${range.to}`
    const exported = exportBytes(format, title, sheetText(sheet))
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    return {
      from: range.from,
      to: range.to,
      groupBy,
      matterIds: sheet.matterIds,
      classification: audit.classification,
      format,
      filename: `associate-roster-${range.from}-${range.to}.${exported.extension}`,
      mediaType: exported.mediaType,
      bytesBase64: exported.bytes.toString("base64"),
      banner: ROSTER_BANNER,
      truncated: sheet.truncated,
    }
  },
}
