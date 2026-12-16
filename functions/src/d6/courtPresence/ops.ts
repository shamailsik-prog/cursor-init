import { randomUUID } from "node:crypto"
import { Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore"
import {
  COURT_APPEARANCES_COLLECTION,
  COURT_ATTENDANCE_LOCATIONS_COLLECTION,
  COURT_ATTENDANCE_LOGS_COLLECTION,
  COURT_GEOFENCES_COLLECTION,
  COURT_OPEN_VISITS_COLLECTION,
  COURT_PRESENCE_EVENTS_COLLECTION,
  COURT_PRESENCE_TRANSPORT,
  COURT_VISITS_COLLECTION,
} from "@/lib/court-presence/collections"
import { evaluateFence, type FencePolicy } from "@/lib/court-presence/geo"
import { calendarOf, coverageOf, visitsFromLogs, type AppearanceFact, type AttendanceFact } from "@/lib/court-presence/report"
import { daySpan, durationMins, isDayKey, pktDayEndMs, pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Data, FirmOperation, Session } from "../../p5/common"
import { isSafeDocId, usersRef } from "../../p5/common"
import { requirePermission } from "../../p5/permission"

/**
 * Module 41 Court Presence Tracker and L2.1 time-log, on the HTTP `api` router.
 *
 * Location is written only for a consented geofence check-in or check-out, into
 * `court_attendance_locations`, and no route returns those coordinates.
 * Attendance logs are created and never updated or deleted; a correction is a new log.
 * Events stay inside the firm (`transmit` is `none`): nothing is sent onward to a phone network or a court.
 */

const CLASSIFICATION = "internal"
const MAX_RANGE_DAYS = 62
const MAX_ROWS = 500
const MAX_MATTERS = 20
const MIN_RADIUS_M = 25
const MAX_RADIUS_M = 5_000
const MIN_ACCURACY_M = 5
const MAX_ACCURACY_M = 200
const CONSENT_PURPOSE = "court_check_in_out_only"
const STAFF = new Set(["partner", "associate", "clerk", "intern"])

const bad = () => new HttpError(400, "invalid_body")
const badQuery = () => new HttpError(400, "invalid_query")
const notFound = () => new HttpError(404, "not_found")

const col = (name: string) => adminDb().collection(name)
const nowOf = (session: Session): number => session.now ?? Date.now()
const iso = (ms: number): string => new Date(ms).toISOString()

function text(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed.length < min || trimmed.length > max) return null
  return trimmed
}

function courtKeyOf(value: unknown): string {
  const key = text(value, 1, 40)
  if (!key || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) throw bad()
  return key
}

function initialsOf(value: unknown): string {
  const raw = text(value, 1, 6)
  if (!raw || !/^[A-Za-z]{1,6}$/.test(raw)) throw bad()
  return raw.toUpperCase()
}

function finite(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw bad()
  return value
}

function policyOf(value: unknown): FencePolicy {
  if (value === undefined || value === "reject") return "reject"
  if (value === "flag") return "flag"
  throw bad()
}

function matterIdsOf(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_MATTERS) throw bad()
  const ids: string[] = []
  for (const item of value) {
    if (!isSafeDocId(item) || ids.includes(item)) throw bad()
    ids.push(item)
  }
  return ids
}

function dayOf(value: unknown): string {
  if (typeof value !== "string" || !isDayKey(value)) throw badQuery()
  return value
}

function rangeOf(data: Data): { from: string; to: string; start: Timestamp; end: Timestamp } {
  const from = dayOf(data.from)
  const to = dayOf(data.to)
  const span = daySpan(from, to)
  if (span < 0 || span > MAX_RANGE_DAYS) throw badQuery()
  return { from, to, start: Timestamp.fromMillis(pktDayStartMs(from)), end: Timestamp.fromMillis(pktDayEndMs(to)) }
}

async function requireMatters(callerFirm: string, caller: Session["caller"], matterIds: readonly string[]): Promise<void> {
  if (matterIds.length === 0) {
    await requirePermission(caller, "court.attendance.write")
    return
  }
  for (const matterId of matterIds) {
    await requirePermission(caller, "court.attendance.write", matterId)
    const row = (await adminDb().collection("matters").doc(matterId).get()).data()
    if (!row || row.firmId !== callerFirm) throw notFound()
  }
}

async function advocateOf(caller: Session["caller"], data: Data): Promise<{ advocateId: string; initials: string }> {
  const advocateId = data.advocateId === undefined ? caller.uid : data.advocateId
  if (!isSafeDocId(advocateId)) throw bad()
  if (advocateId !== caller.uid && caller.role !== "partner") throw new HttpError(403, "not_self")
  const user = (await usersRef().doc(advocateId).get()).data()
  if (!user || user.firmId !== caller.firmId || user.active !== true) throw notFound()
  if (typeof user.role !== "string" || !STAFF.has(user.role)) throw new HttpError(403, "role_not_permitted")
  return { advocateId, initials: initialsOf(data.initials) }
}

type GeofenceRow = {
  courtKey: string
  name: string
  lat: number
  lng: number
  radiusMeters: number
  accuracyMaxMeters: number
  outOfFence: FencePolicy
  active: boolean
}

function geofenceView(id: string, row: DocumentData) {
  return {
    geofenceId: id,
    courtKey: row.courtKey as string,
    name: row.name as string,
    lat: row.lat as number,
    lng: row.lng as number,
    radiusMeters: row.radiusMeters as number,
    accuracyMaxMeters: row.accuracyMaxMeters as number,
    outOfFence: row.outOfFence as FencePolicy,
    active: row.active === true,
  }
}

function readFence(row: DocumentData | undefined): GeofenceRow | null {
  if (!row || row.active !== true) return null
  const outOfFence: FencePolicy = row.outOfFence === "flag" ? "flag" : "reject"
  return {
    courtKey: String(row.courtKey),
    name: String(row.name),
    lat: Number(row.lat),
    lng: Number(row.lng),
    radiusMeters: Number(row.radiusMeters),
    accuracyMaxMeters: Number(row.accuracyMaxMeters),
    outOfFence,
    active: true,
  }
}

type Move = "check_in" | "check_out"

type MoveDecision = {
  source: "geofence" | "manual"
  disposition: "accepted" | "flagged" | "rejected"
  flagged: boolean
  distanceMeters: number | null
  location: { lat: number; lng: number; accuracyMeters: number } | null
  code: string | null
}

function decideMove(data: Data, fence: GeofenceRow | null): MoveDecision {
  if (data.locationConsent !== true) throw new HttpError(422, "location_consent_required")
  const source = data.source
  if (source !== "geofence" && source !== "manual") throw bad()
  if (source === "manual") {
    if (data.gpsUnavailable !== true) throw new HttpError(422, "manual_requires_gps_unavailable")
    return { source, disposition: "flagged", flagged: true, distanceMeters: null, location: null, code: null }
  }
  if (!fence) throw new HttpError(422, "geofence_inactive")
  const lat = finite(data.lat, -90, 90)
  const lng = finite(data.lng, -180, 180)
  const accuracyMeters = finite(data.accuracyMeters, 0, 100_000)
  const verdict = evaluateFence({
    lat,
    lng,
    accuracyMeters,
    centerLat: fence.lat,
    centerLng: fence.lng,
    radiusMeters: fence.radiusMeters,
    accuracyMaxMeters: fence.accuracyMaxMeters,
    outOfFence: fence.outOfFence,
  })
  if (!verdict.ok && verdict.code === "invalid_location") throw bad()
  if (!verdict.ok && verdict.code === "location_inaccurate") {
    return { source, disposition: "rejected", flagged: true, distanceMeters: null, location: { lat, lng, accuracyMeters }, code: "location_inaccurate" }
  }
  if (!verdict.ok) {
    return {
      source,
      disposition: "rejected",
      flagged: true,
      distanceMeters: verdict.distanceMeters,
      location: { lat, lng, accuracyMeters },
      code: "outside_geofence",
    }
  }
  return {
    source,
    disposition: verdict.disposition,
    flagged: verdict.flagged,
    distanceMeters: verdict.distanceMeters,
    location: { lat, lng, accuracyMeters },
    code: null,
  }
}

function logDoc(input: {
  firmId: string
  logId: string
  visitId: string | null
  advocateId: string
  initials: string
  courtKey: string
  court: string
  matterId: string | null
  casesAttended: string[]
  kind: "check_in" | "check_out" | "correction"
  source: "geofence" | "manual"
  disposition: "accepted" | "flagged" | "rejected"
  flagged: boolean
  at: Timestamp
  dayKey: string
  distanceMeters: number | null
  correctsLogId: string | null
  correctedAt: Timestamp | null
  note: string | null
  actorId: string
}) {
  return {
    firmId: input.firmId,
    logId: input.logId,
    visitId: input.visitId,
    advocateId: input.advocateId,
    initials: input.initials,
    courtKey: input.courtKey,
    court: input.court,
    matterId: input.matterId,
    casesAttended: input.casesAttended,
    kind: input.kind,
    source: input.source,
    disposition: input.disposition,
    flagged: input.flagged,
    at: input.at,
    dayKey: input.dayKey,
    distanceMeters: input.distanceMeters,
    correctsLogId: input.correctsLogId,
    correctedAt: input.correctedAt,
    note: input.note,
    consent: { granted: true, purpose: CONSENT_PURPOSE, at: input.at },
    immutable: true,
    classification: CLASSIFICATION,
    createdBy: input.actorId,
    createdAt: input.at,
  }
}

function factOf(id: string, row: DocumentData): AttendanceFact {
  const at = row.at instanceof Timestamp ? row.at.toMillis() : 0
  const corrected = row.correctedAt instanceof Timestamp ? row.correctedAt.toMillis() : null
  return {
    logId: id,
    advocateId: String(row.advocateId ?? ""),
    initials: String(row.initials ?? ""),
    courtKey: String(row.courtKey ?? ""),
    court: String(row.court ?? ""),
    kind: row.kind,
    source: row.source === "manual" ? "manual" : "geofence",
    disposition: row.disposition,
    atMs: at,
    visitId: typeof row.visitId === "string" ? row.visitId : null,
    casesAttended: Array.isArray(row.casesAttended) ? row.casesAttended.filter((item): item is string => typeof item === "string") : [],
    flagged: row.flagged === true,
    correctsLogId: typeof row.correctsLogId === "string" ? row.correctsLogId : null,
    correctedAtMs: corrected,
  }
}

function appearanceFact(id: string, row: DocumentData): AppearanceFact {
  const scheduled = row.scheduledAt instanceof Timestamp ? row.scheduledAt.toDate().toISOString() : ""
  return {
    appearanceId: id,
    matterId: String(row.matterId ?? ""),
    court: String(row.court ?? ""),
    bench: String(row.bench ?? ""),
    dayKey: String(row.dayKey ?? ""),
    scheduledAt: scheduled,
    briefHolderId: String(row.briefHolderId ?? ""),
    briefHolderInitials: String(row.briefHolderInitials ?? ""),
    appearedById: typeof row.appearedById === "string" ? row.appearedById : null,
    appearedByInitials: typeof row.appearedByInitials === "string" ? row.appearedByInitials : null,
    outcome: typeof row.outcome === "string" && row.outcome !== "" ? row.outcome : null,
  }
}

function visitView(row: ReturnType<typeof visitsFromLogs>[number]) {
  return {
    visitId: row.visitId,
    advocateId: row.advocateId,
    initials: row.initials,
    courtKey: row.courtKey,
    court: row.court,
    inTime: row.inMs === null ? null : iso(row.inMs),
    outTime: row.outMs === null ? null : iso(row.outMs),
    durationMins: row.durationMins,
    source: row.source,
    flagged: row.flagged,
    casesAttended: row.casesAttended,
    corrected: row.corrected,
  }
}

async function logsInRange(firmId: string, start: Timestamp, end: Timestamp): Promise<AttendanceFact[]> {
  const snap = await col(COURT_ATTENDANCE_LOGS_COLLECTION)
    .where("firmId", "==", firmId)
    .where("at", ">=", start)
    .where("at", "<", end)
    .orderBy("at", "asc")
    .limit(MAX_ROWS)
    .get()
  return snap.docs.map((doc) => factOf(doc.id, doc.data()))
}

const IN_QUERY = 30

/** Corrections are fetched by the log they amend, not by the day they were entered. */
async function correctionsFor(firmId: string, logIds: readonly string[]): Promise<AttendanceFact[]> {
  const ids = [...new Set(logIds.filter((id) => id !== ""))]
  const found: AttendanceFact[] = []
  for (let i = 0; i < ids.length; i += IN_QUERY) {
    const chunk = ids.slice(i, i + IN_QUERY)
    const snap = await col(COURT_ATTENDANCE_LOGS_COLLECTION)
      .where("firmId", "==", firmId)
      .where("correctsLogId", "in", chunk)
      .limit(MAX_ROWS)
      .get()
    for (const doc of snap.docs) found.push(factOf(doc.id, doc.data()))
  }
  return found
}

async function logsForVisit(firmId: string, visitId: string): Promise<AttendanceFact[]> {
  const snap = await col(COURT_ATTENDANCE_LOGS_COLLECTION)
    .where("firmId", "==", firmId)
    .where("visitId", "==", visitId)
    .limit(MAX_ROWS)
    .get()
  return snap.docs.map((doc) => factOf(doc.id, doc.data()))
}

function mergeFacts(groups: readonly (readonly AttendanceFact[])[]): AttendanceFact[] {
  const byId = new Map<string, AttendanceFact>()
  for (const group of groups) for (const fact of group) byId.set(fact.logId, fact)
  return [...byId.values()]
}

function openId(firmId: string, advocateId: string, courtKey: string): string {
  return `${firmId}__${advocateId}__${courtKey}`
}

function fenceId(firmId: string, courtKey: string): string {
  return `${firmId}__${courtKey}`
}

/** upsertCourtGeofence: one centre and radius per court key. Partner only. */
export const upsertCourtGeofenceOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.geofence.manage",
  target: COURT_GEOFENCES_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    const courtKey = courtKeyOf(data.courtKey)
    const name = text(data.name, 1, 80)
    if (!name) throw bad()
    const lat = finite(data.lat, -90, 90)
    const lng = finite(data.lng, -180, 180)
    const radiusMeters = finite(data.radiusMeters, MIN_RADIUS_M, MAX_RADIUS_M)
    const accuracyMaxMeters = finite(data.accuracyMaxMeters ?? 50, MIN_ACCURACY_M, MAX_ACCURACY_M)
    const outOfFence = policyOf(data.outOfFence)
    const active = data.active === undefined ? true : data.active
    if (typeof active !== "boolean") throw bad()
    await requirePermission(caller, "court.geofence.manage")
    const id = fenceId(caller.firmId, courtKey)
    audit.target = `${COURT_GEOFENCES_COLLECTION}/${id}`
    const at = Timestamp.fromMillis(nowOf(session))
    const ref = col(COURT_GEOFENCES_COLLECTION).doc(id)
    const saved = await adminDb().runTransaction(async (tx) => {
      const prev = (await tx.get(ref)).data()
      if (prev && prev.firmId !== caller.firmId) throw notFound()
      const row = {
        firmId: caller.firmId,
        courtKey,
        name,
        lat,
        lng,
        radiusMeters,
        accuracyMaxMeters,
        outOfFence,
        active,
        classification: CLASSIFICATION,
        updatedAt: at,
        updatedBy: caller.uid,
        createdAt: prev?.createdAt instanceof Timestamp ? prev.createdAt : at,
      }
      await audit.stage(tx, "allow", "ok")
      tx.set(ref, row)
      return row
    })
    audit.committed()
    return geofenceView(id, saved)
  },
}

/** listCourtGeofences: the firm's configured courts. */
export const listCourtGeofencesOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.geofence.read",
  target: COURT_GEOFENCES_COLLECTION,
  run: async ({ caller }, _data, audit) => {
    audit.firmId = caller.firmId
    audit.target = `${COURT_GEOFENCES_COLLECTION}`
    await requirePermission(caller, "court.geofence.read")
    const snap = await col(COURT_GEOFENCES_COLLECTION).where("firmId", "==", caller.firmId).limit(MAX_ROWS).get()
    await audit.allow()
    return {
      items: snap.docs
        .map((doc) => geofenceView(doc.id, doc.data()))
        .sort((a, b) => a.courtKey.localeCompare(b.courtKey)),
    }
  },
}

/** assignAppearance: who is briefed for a hearing on a matter. */
export const assignAppearanceOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: COURT_APPEARANCES_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    if (!isSafeDocId(data.matterId)) throw bad()
    const matterId = data.matterId
    const court = text(data.court, 1, 80)
    const bench = text(data.bench, 1, 80)
    const scheduledRaw = text(data.scheduledAt, 10, 40)
    if (!court || !bench || !scheduledRaw) throw bad()
    const scheduledMs = Date.parse(scheduledRaw)
    if (!Number.isFinite(scheduledMs)) throw bad()
    await requirePermission(caller, "court.appearance.write", matterId)
    const holder = await advocateOf(caller, { ...data, advocateId: data.briefHolderId ?? caller.uid, initials: data.briefHolderInitials ?? data.initials })
    const matter = (await adminDb().collection("matters").doc(matterId).get()).data()
    if (!matter || matter.firmId !== caller.firmId) throw notFound()
    const id = randomUUID()
    audit.target = `${COURT_APPEARANCES_COLLECTION}/${id}`
    const at = Timestamp.fromMillis(nowOf(session))
    const scheduledAt = Timestamp.fromMillis(scheduledMs)
    const ref = col(COURT_APPEARANCES_COLLECTION).doc(id)
    await adminDb().runTransaction(async (tx) => {
      const row = {
        firmId: caller.firmId,
        matterId,
        court,
        courtKey: data.courtKey === undefined ? null : courtKeyOf(data.courtKey),
        bench,
        scheduledAt,
        dayKey: pktDayKey(scheduledMs),
        briefHolderId: holder.advocateId,
        briefHolderInitials: holder.initials,
        appearedById: null,
        appearedByInitials: null,
        outcome: null,
        classification: CLASSIFICATION,
        createdAt: at,
        createdBy: caller.uid,
        updatedAt: at,
      }
      await audit.stage(tx, "allow", "ok")
      tx.create(ref, row)
    })
    audit.committed()
    return { appearanceId: id, matterId, briefHolderId: holder.advocateId, briefHolderInitials: holder.initials }
  },
}

async function loadAppearance(firmId: string, appearanceId: string): Promise<{ id: string; row: DocumentData }> {
  if (!isSafeDocId(appearanceId)) throw bad()
  const snap = await col(COURT_APPEARANCES_COLLECTION).doc(appearanceId).get()
  const row = snap.data()
  if (!row || row.firmId !== firmId) throw notFound()
  return { id: snap.id, row }
}

/** recordBriefHolder: who holds the brief, which may differ from who appears. */
export const recordBriefHolderOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: COURT_APPEARANCES_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    if (!isSafeDocId(data.appearanceId)) throw bad()
    const appearanceId = data.appearanceId
    const existing = await loadAppearance(caller.firmId, appearanceId)
    await requirePermission(caller, "court.appearance.write", String(existing.row.matterId))
    const holder = await advocateOf(caller, { advocateId: data.briefHolderId, initials: data.briefHolderInitials ?? data.initials })
    audit.target = `${COURT_APPEARANCES_COLLECTION}/${appearanceId}`
    const at = Timestamp.fromMillis(nowOf(session))
    await adminDb().runTransaction(async (tx) => {
      const fresh = (await tx.get(col(COURT_APPEARANCES_COLLECTION).doc(appearanceId))).data()
      if (!fresh || fresh.firmId !== caller.firmId) throw notFound()
      await audit.stage(tx, "allow", "ok")
      tx.update(col(COURT_APPEARANCES_COLLECTION).doc(appearanceId), {
        briefHolderId: holder.advocateId,
        briefHolderInitials: holder.initials,
        updatedAt: at,
        updatedBy: caller.uid,
      })
    })
    audit.committed()
    return { appearanceId, briefHolderId: holder.advocateId, briefHolderInitials: holder.initials }
  },
}

/** recordHearingOutcome: what happened, and who actually appeared. */
export const recordHearingOutcomeOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.write",
  target: COURT_APPEARANCES_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    if (!isSafeDocId(data.appearanceId)) throw bad()
    const outcome = text(data.outcome, 1, 500)
    if (!outcome) throw bad()
    const existing = await loadAppearance(caller.firmId, data.appearanceId)
    await requirePermission(caller, "court.appearance.write", String(existing.row.matterId))
    const appeared = await advocateOf(caller, {
      advocateId: data.appearedById ?? caller.uid,
      initials: data.appearedByInitials ?? data.initials,
    })
    const appearanceId = data.appearanceId
    audit.target = `${COURT_APPEARANCES_COLLECTION}/${appearanceId}`
    const at = Timestamp.fromMillis(nowOf(session))
    await adminDb().runTransaction(async (tx) => {
      const fresh = (await tx.get(col(COURT_APPEARANCES_COLLECTION).doc(appearanceId))).data()
      if (!fresh || fresh.firmId !== caller.firmId) throw notFound()
      await audit.stage(tx, "allow", "ok")
      tx.update(col(COURT_APPEARANCES_COLLECTION).doc(appearanceId), {
        outcome,
        appearedById: appeared.advocateId,
        appearedByInitials: appeared.initials,
        updatedAt: at,
        updatedBy: caller.uid,
      })
    })
    audit.committed()
    return {
      appearanceId: data.appearanceId,
      matterId: existing.row.matterId as string,
      appearedById: appeared.advocateId,
      appearedByInitials: appeared.initials,
      outcome,
    }
  },
}

async function appearancesInRange(firmId: string, start: Timestamp, end: Timestamp): Promise<AppearanceFact[]> {
  const snap = await col(COURT_APPEARANCES_COLLECTION)
    .where("firmId", "==", firmId)
    .where("scheduledAt", ">=", start)
    .where("scheduledAt", "<", end)
    .orderBy("scheduledAt", "asc")
    .limit(MAX_ROWS)
    .get()
  return snap.docs.map((doc) => appearanceFact(doc.id, doc.data()))
}

/** listAppearances: calendar rows for a Pakistan-date range. No coordinates. */
export const listAppearancesOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: COURT_APPEARANCES_COLLECTION,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = COURT_APPEARANCES_COLLECTION
    await requirePermission(caller, "court.appearance.read")
    const range = rangeOf(data)
    const items = await appearancesInRange(caller.firmId, range.start, range.end)
    await audit.allow()
    return { from: range.from, to: range.to, days: calendarOf(items), truncated: items.length >= MAX_ROWS }
  },
}

/** getCoverageStats: hearings per lawyer and per court. No coordinates. */
export const getCoverageStatsOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.appearance.read",
  target: COURT_APPEARANCES_COLLECTION,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = COURT_APPEARANCES_COLLECTION
    await requirePermission(caller, "court.appearance.read")
    const range = rangeOf(data)
    const items = await appearancesInRange(caller.firmId, range.start, range.end)
    await audit.allow()
    return { from: range.from, to: range.to, ...coverageOf(items), truncated: items.length >= MAX_ROWS }
  },
}

async function loadFence(firmId: string, courtKey: string): Promise<GeofenceRow | null> {
  const row = (await col(COURT_GEOFENCES_COLLECTION).doc(fenceId(firmId, courtKey)).get()).data()
  if (row && row.firmId !== firmId) return null
  return readFence(row)
}

function stageLocation(tx: Transaction, logId: string, firmId: string, at: Timestamp, point: { lat: number; lng: number; accuracyMeters: number }, kind: Move) {
  tx.create(col(COURT_ATTENDANCE_LOCATIONS_COLLECTION).doc(logId), {
    firmId,
    logId,
    kind,
    lat: point.lat,
    lng: point.lng,
    accuracyMeters: point.accuracyMeters,
    recordedAt: at,
    classification: CLASSIFICATION,
  })
}

function stageEvent(
  tx: Transaction,
  firmId: string,
  type: "court.checkin" | "court.checkout",
  at: Timestamp,
  body: Record<string, unknown>
) {
  const id = randomUUID()
  tx.create(col(COURT_PRESENCE_EVENTS_COLLECTION).doc(id), {
    firmId,
    type,
    at,
    dayKey: pktDayKey(at.toMillis()),
    transmit: COURT_PRESENCE_TRANSPORT,
    classification: CLASSIFICATION,
    createdAt: at,
    ...body,
  })
}

/** checkIn: server-side fence, or a manual override when GPS is unavailable. */
export const checkInOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.attendance.write",
  target: COURT_ATTENDANCE_LOGS_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    const courtKey = courtKeyOf(data.courtKey)
    const matterIds = matterIdsOf(data.matterIds)
    await requireMatters(caller.firmId, caller, matterIds)
    const advocate = await advocateOf(caller, data)
    const fence = await loadFence(caller.firmId, courtKey)
    const decision = decideMove(data, fence)
    const atMs = nowOf(session)
    const at = Timestamp.fromMillis(atMs)
    const logId = randomUUID()
    const visitId = decision.disposition === "rejected" ? null : randomUUID()
    const court = fence?.name ?? courtKey
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const pointer = col(COURT_OPEN_VISITS_COLLECTION).doc(openId(caller.firmId, advocate.advocateId, courtKey))
    await adminDb().runTransaction(async (tx) => {
      const open = await tx.get(pointer)
      if (decision.disposition !== "rejected" && open.exists) throw new HttpError(409, "already_checked_in")
      const reason = decision.code ?? "ok"
      await audit.stage(tx, decision.disposition === "rejected" ? "deny" : "allow", reason, {
        effect: true,
      })
      tx.create(
        col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(logId),
        logDoc({
          firmId: caller.firmId,
          logId,
          visitId,
          advocateId: advocate.advocateId,
          initials: advocate.initials,
          courtKey,
          court,
          matterId: matterIds[0] ?? null,
          casesAttended: matterIds,
          kind: "check_in",
          source: decision.source,
          disposition: decision.disposition,
          flagged: decision.flagged,
          at,
          dayKey: pktDayKey(atMs),
          distanceMeters: decision.distanceMeters,
          correctsLogId: null,
          correctedAt: null,
          note: null,
          actorId: caller.uid,
        })
      )
      if (decision.location) stageLocation(tx, logId, caller.firmId, at, decision.location, "check_in")
      if (visitId) {
        tx.create(col(COURT_VISITS_COLLECTION).doc(visitId), {
          firmId: caller.firmId,
          visitId,
          advocateId: advocate.advocateId,
          initials: advocate.initials,
          courtKey,
          court,
          matterId: matterIds[0] ?? null,
          casesAttended: matterIds,
          inTime: at,
          outTime: null,
          durationMins: null,
          dayKey: pktDayKey(atMs),
          source: decision.source,
          flagged: decision.flagged,
          checkInLogId: logId,
          checkOutLogId: null,
          classification: CLASSIFICATION,
          createdAt: at,
        })
        tx.create(pointer, {
          firmId: caller.firmId,
          advocateId: advocate.advocateId,
          courtKey,
          visitId,
          classification: CLASSIFICATION,
        })
        stageEvent(tx, caller.firmId, "court.checkin", at, {
          advocateId: advocate.advocateId,
          courtKey,
          visitId,
          inTime: at,
          casesAttended: matterIds,
        })
      }
    })
    audit.committed()
    if (decision.code) throw new HttpError(422, decision.code)
    return {
      visitId,
      logId,
      advocateId: advocate.advocateId,
      courtKey,
      inTime: iso(atMs),
      disposition: decision.disposition,
      flagged: decision.flagged,
      source: decision.source,
    }
  },
}

/** checkOut: closes the open visit and records duration. */
export const checkOutOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.attendance.write",
  target: COURT_ATTENDANCE_LOGS_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    const courtKey = courtKeyOf(data.courtKey)
    const matterIds = matterIdsOf(data.matterIds)
    await requireMatters(caller.firmId, caller, matterIds)
    const advocate = await advocateOf(caller, data)
    const fence = await loadFence(caller.firmId, courtKey)
    const decision = decideMove(data, fence)
    const atMs = nowOf(session)
    const at = Timestamp.fromMillis(atMs)
    const logId = randomUUID()
    const court = fence?.name ?? courtKey
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const pointerRef = col(COURT_OPEN_VISITS_COLLECTION).doc(openId(caller.firmId, advocate.advocateId, courtKey))
    const closed = await adminDb().runTransaction(async (tx) => {
      const pointer = await tx.get(pointerRef)
      const visitId = pointer.data()?.visitId
      if (decision.disposition !== "rejected" && (typeof visitId !== "string" || pointer.data()?.firmId !== caller.firmId)) {
        throw new HttpError(409, "not_checked_in")
      }
      const visitRef = typeof visitId === "string" ? col(COURT_VISITS_COLLECTION).doc(visitId) : null
      const visit = visitRef ? (await tx.get(visitRef)).data() : undefined
      if (decision.disposition !== "rejected" && (!visit || visit.firmId !== caller.firmId || visit.outTime)) {
        throw new HttpError(409, "not_checked_in")
      }
      const inMs = visit?.inTime instanceof Timestamp ? visit.inTime.toMillis() : atMs
      const mins = durationMins(inMs, atMs)
      const cases = matterIds.length > 0 ? matterIds : Array.isArray(visit?.casesAttended) ? (visit.casesAttended as string[]) : []
      await audit.stage(tx, decision.disposition === "rejected" ? "deny" : "allow", decision.code ?? "ok", { effect: true })
      tx.create(
        col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(logId),
        logDoc({
          firmId: caller.firmId,
          logId,
          visitId: decision.disposition === "rejected" ? null : (visitId as string),
          advocateId: advocate.advocateId,
          initials: advocate.initials,
          courtKey,
          court,
          matterId: cases[0] ?? null,
          casesAttended: cases,
          kind: "check_out",
          source: decision.source,
          disposition: decision.disposition,
          flagged: decision.flagged,
          at,
          dayKey: pktDayKey(atMs),
          distanceMeters: decision.distanceMeters,
          correctsLogId: null,
          correctedAt: null,
          note: null,
          actorId: caller.uid,
        })
      )
      if (decision.location) stageLocation(tx, logId, caller.firmId, at, decision.location, "check_out")
      if (decision.disposition !== "rejected" && visitRef) {
        tx.update(visitRef, {
          outTime: at,
          durationMins: mins,
          checkOutLogId: logId,
          flagged: visit?.flagged === true || decision.flagged,
          casesAttended: cases,
          matterId: cases[0] ?? visit?.matterId ?? null,
        })
        tx.delete(pointerRef)
        stageEvent(tx, caller.firmId, "court.checkout", at, {
          advocateId: advocate.advocateId,
          courtKey,
          visitId,
          outTime: at,
          durationMins: mins,
          casesAttended: cases,
        })
      }
      return { visitId: decision.disposition === "rejected" ? null : (visitId as string), durationMins: mins, cases }
    })
    audit.committed()
    if (decision.code) throw new HttpError(422, decision.code)
    return {
      visitId: closed.visitId,
      logId,
      advocateId: advocate.advocateId,
      courtKey,
      outTime: iso(atMs),
      durationMins: closed.durationMins,
      disposition: decision.disposition,
      flagged: decision.flagged,
      source: decision.source,
      casesAttended: closed.cases,
    }
  },
}

/** correctAttendance: a new log. The original row is left as it was written. */
export const correctAttendanceOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.attendance.correct",
  target: COURT_ATTENDANCE_LOGS_COLLECTION,
  run: async (session, data, audit) => {
    const { caller } = session
    audit.firmId = caller.firmId
    if (!isSafeDocId(data.logId)) throw bad()
    const note = text(data.note, 1, 300)
    if (!note) throw bad()
    let correctedAt: Timestamp | null = null
    if (data.correctedAt !== undefined) {
      const raw = text(data.correctedAt, 10, 40)
      const ms = raw ? Date.parse(raw) : Number.NaN
      if (!Number.isFinite(ms)) throw bad()
      correctedAt = Timestamp.fromMillis(ms)
    }
    await requirePermission(caller, "court.attendance.correct")
    const originalLogId = data.logId
    const originalRef = col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(originalLogId)
    const logId = randomUUID()
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const at = Timestamp.fromMillis(nowOf(session))
    const saved = await adminDb().runTransaction(async (tx) => {
      const original = (await tx.get(originalRef)).data()
      if (!original || original.firmId !== caller.firmId) throw notFound()
      if (original.kind === "correction") throw new HttpError(422, "cannot_correct_correction")
      await audit.stage(tx, "allow", "ok")
      const row = logDoc({
        firmId: caller.firmId,
        logId,
        visitId: typeof original.visitId === "string" ? original.visitId : null,
        advocateId: String(original.advocateId),
        initials: String(original.initials),
        courtKey: String(original.courtKey),
        court: String(original.court),
        matterId: typeof original.matterId === "string" ? original.matterId : null,
        casesAttended: Array.isArray(original.casesAttended) ? original.casesAttended.filter((item): item is string => typeof item === "string") : [],
        kind: "correction",
        source: original.source === "manual" ? "manual" : "geofence",
        disposition: "accepted",
        flagged: false,
        at,
        dayKey: pktDayKey(at.toMillis()),
        distanceMeters: null,
        correctsLogId: originalLogId,
        correctedAt,
        note,
        actorId: caller.uid,
      })
      tx.create(col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(logId), row)
      return row
    })
    audit.committed()
    return { logId, correctsLogId: data.logId, note: saved.note, correctedAt: correctedAt ? correctedAt.toDate().toISOString() : null }
  },
}

/** getVisitReport: one visit, times and duration, no coordinates. */
export const getVisitReportOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.attendance.read",
  target: COURT_VISITS_COLLECTION,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    if (typeof data.visitId !== "string" || !isSafeDocId(data.visitId)) throw badQuery()
    await requirePermission(caller, "court.attendance.read")
    const visit = (await col(COURT_VISITS_COLLECTION).doc(data.visitId).get()).data()
    if (!visit || visit.firmId !== caller.firmId) throw notFound()
    audit.target = `${COURT_VISITS_COLLECTION}/${data.visitId}`
    const facts = await logsForVisit(caller.firmId, data.visitId)
    const row = visitsFromLogs(facts).find((item) => item.visitId === data.visitId)
    await audit.allow()
    const inMs = visit.inTime instanceof Timestamp ? visit.inTime.toMillis() : null
    const outMs = visit.outTime instanceof Timestamp ? visit.outTime.toMillis() : null
    return (
      row ? visitView(row) : {
        visitId: data.visitId,
        advocateId: visit.advocateId ?? null,
        initials: visit.initials ?? "",
        courtKey: visit.courtKey ?? "",
        court: visit.court ?? "",
        inTime: inMs === null ? null : iso(inMs),
        outTime: outMs === null ? null : iso(outMs),
        durationMins: typeof visit.durationMins === "number" ? visit.durationMins : null,
        source: visit.source === "manual" ? "manual" : "geofence",
        flagged: visit.flagged === true,
        casesAttended: Array.isArray(visit.casesAttended) ? visit.casesAttended : [],
        corrected: false,
      }
    )
  },
}

/** getAttendanceReport: the firm's Pakistan-day attendance. No coordinates. */
export const getAttendanceReportOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "court.attendance.read",
  target: COURT_ATTENDANCE_LOGS_COLLECTION,
  run: async ({ caller }, data, audit) => {
    audit.firmId = caller.firmId
    audit.target = COURT_ATTENDANCE_LOGS_COLLECTION
    await requirePermission(caller, "court.attendance.read")
    const date = dayOf(data.date)
    const start = Timestamp.fromMillis(pktDayStartMs(date))
    const end = Timestamp.fromMillis(pktDayEndMs(date) + 18 * 60 * 60 * 1000)
    const movements = await logsInRange(caller.firmId, start, end)
    const corrections = await correctionsFor(
      caller.firmId,
      movements.filter((fact) => fact.kind !== "correction").map((fact) => fact.logId)
    )
    const facts = mergeFacts([movements, corrections])
    const dayStart = pktDayStartMs(date)
    const dayEnd = pktDayEndMs(date)
    const visits = visitsFromLogs(facts).filter((visit) => visit.inMs !== null && visit.inMs >= dayStart && visit.inMs < dayEnd)
    const byAdvocate = new Map<string, { advocateId: string; initials: string; visits: ReturnType<typeof visitView>[] }>()
    for (const visit of visits) {
      const bucket = byAdvocate.get(visit.advocateId) ?? { advocateId: visit.advocateId, initials: visit.initials, visits: [] }
      bucket.visits.push(visitView(visit))
      byAdvocate.set(visit.advocateId, bucket)
    }
    await audit.allow()
    return {
      date,
      rows: [...byAdvocate.values()].sort((a, b) => a.advocateId.localeCompare(b.advocateId)),
      truncated: facts.length >= MAX_ROWS,
    }
  },
}
