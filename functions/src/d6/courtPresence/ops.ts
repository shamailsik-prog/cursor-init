import { randomUUID } from "node:crypto"
import { Timestamp, type DocumentData, type QueryDocumentSnapshot, type Transaction } from "firebase-admin/firestore"
import { isClassification } from "@/platform/p1/types"
import { decide } from "@/platform/p5/permissionDecision"
import { MATTER_TOMBSTONES, isTombstoneFor } from "@/platform/retention/tombstone"
import {
  COURT_APPEARANCES_COLLECTION,
  COURT_ATTENDANCE_LOCATIONS_COLLECTION,
  COURT_ATTENDANCE_LOGS_COLLECTION,
  COURT_GEOFENCES_COLLECTION,
  COURT_OPEN_VISITS_COLLECTION,
  COURT_PRESENCE_EVENTS_COLLECTION,
  COURT_PRESENCE_TRANSPORT,
  COURT_VISITS_COLLECTION,
  openVisitDocId,
} from "@/lib/court-presence/collections"
import { evaluateFence, type FencePolicy } from "@/lib/court-presence/geo"
import { applyCorrections, calendarOf, coverageOf, visitsFromLogs, type AppearanceFact, type AttendanceFact } from "@/lib/court-presence/report"
import { OPEN_VISIT_MAX_MS, daySpan, durationMins, isDayKey, pktDayEndMs, pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Data, FirmOperation, Session } from "../../p5/common"
import { isSafeDocId, usersRef } from "../../p5/common"
import { requirePermission } from "../../p5/permission"

/**
 * Module 41 Court Presence Tracker and L2.1 time-log, on the HTTP `api` router.
 *
 * A location fix is written only for a consented geofence check-in or check-out that
 * is accepted or flagged, into `court_attendance_locations`. A refused attempt keeps
 * distance, accuracy and reason, and no coordinates. No route returns coordinates.
 * Attendance logs are created and never updated or deleted; a correction is a new log.
 * Events stay inside the firm (`transmit` is `none`): nothing is sent onward to a phone network or a court.
 */

const CLASSIFICATION = "internal"
const MAX_RANGE_DAYS = 62
const MAX_ROWS = 500

/** Tests lower the page size. It applies only when this process is the Firestore emulator. */
export const courtPresenceTestSeam: { maxRows?: number } = {}

/** Page size. The seam is ignored in production and whenever the emulator host is unset. */
export function courtRowLimit(
  env: { nodeEnv: string | undefined; emulatorHost: string | undefined },
  seam: number | undefined
): number {
  const emulator = env.nodeEnv !== "production" && typeof env.emulatorHost === "string" && env.emulatorHost !== ""
  if (emulator && typeof seam === "number" && Number.isInteger(seam) && seam > 0 && seam <= MAX_ROWS) return seam
  return MAX_ROWS
}

function rowLimit(): number {
  return courtRowLimit(
    { nodeEnv: process.env.NODE_ENV, emulatorHost: process.env.FIRESTORE_EMULATOR_HOST },
    courtPresenceTestSeam.maxRows
  )
}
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

function profileInitials(user: DocumentData): string {
  const raw = user.initials
  if (typeof raw !== "string" || !/^[A-Za-z]{1,6}$/.test(raw)) throw new HttpError(422, "initials_not_on_profile")
  return raw.toUpperCase()
}

/** A civil timestamp must name its zone (`Z` or a numeric offset). */
function zonedMs(value: unknown): number {
  const raw = text(value, 16, 40)
  if (!raw || !/(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) throw bad()
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) throw bad()
  return ms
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

function linkedMatterIds(row: DocumentData): string[] {
  const ids: string[] = []
  if (typeof row.matterId === "string" && row.matterId !== "") ids.push(row.matterId)
  if (Array.isArray(row.casesAttended)) {
    for (const item of row.casesAttended) {
      if (typeof item === "string" && item !== "" && !ids.includes(item)) ids.push(item)
    }
  }
  return ids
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
  return { advocateId, initials: profileInitials(user) }
}

/**
 * The brief holder is named on the matter. A partner may not name a lawyer the matter wall
 * would hide the file from: not a member, under-cleared, or the matter is gone.
 */
async function requireHolderOnMatter(caller: Session["caller"], holderId: string, matterId: string): Promise<void> {
  const db = adminDb()
  const [userSnap, matterSnap, tombSnap, memberSnap] = await Promise.all([
    usersRef().doc(holderId).get(),
    db.collection("matters").doc(matterId).get(),
    db.collection(MATTER_TOMBSTONES).doc(matterId).get(),
    db.collection("matter_members").doc(`${matterId}_${holderId}`).get(),
  ])
  const user = userSnap.data()
  const data = matterSnap.data()
  const deleted = isTombstoneFor(tombSnap.data(), caller.firmId, matterId)
  const matter = data
    ? { firmId: String(data.firmId ?? ""), classification: data.classification, deleted }
    : deleted
      ? { firmId: caller.firmId, classification: tombSnap.data()?.classification, deleted: true }
      : null
  const isMember = Boolean(matter && matter.firmId === caller.firmId && !deleted && memberSnap.exists)
  if (!isClassification(user?.clearanceLevel)) throw new HttpError(403, "clearance")
  const decision = decide(
    {
      role: typeof user?.role === "string" ? user.role : "",
      firmId: caller.firmId,
      clearanceLevel: user.clearanceLevel,
    },
    "court.appearance.read",
    matter,
    isMember
  )
  if (decision.allow) return
  throw new HttpError(403, decision.reason === "partner-only" ? "partner_only" : decision.reason.replaceAll("-", "_"))
}

/**
 * A geofence fix is the caller's own position. An entry for someone else is manual,
 * flagged, and stored with no coordinates. The actor is the caller, not the subject.
 */
function asSelfOrProxy(callerUid: string, advocateId: string, decision: MoveDecision): MoveDecision {
  if (advocateId === callerUid) return decision
  if (decision.source !== "manual") throw new HttpError(422, "proxy_requires_manual")
  return {
    source: "manual",
    disposition: "flagged",
    flagged: true,
    distanceMeters: null,
    accuracyMeters: null,
    location: null,
    code: null,
  }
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
  accuracyMeters: number | null
  location: { lat: number; lng: number; accuracyMeters: number } | null
  code: string | null
}

function decideMove(data: Data, fence: GeofenceRow | null): MoveDecision {
  if (data.locationConsent !== true) throw new HttpError(422, "location_consent_required")
  const source = data.source
  if (source !== "geofence" && source !== "manual") throw bad()
  // A manual entry, including one at a court with no fence, is flagged and stores no coordinates.
  if (source === "manual") {
    if (data.gpsUnavailable !== true) throw new HttpError(422, "manual_requires_gps_unavailable")
    return { source, disposition: "flagged", flagged: true, distanceMeters: null, accuracyMeters: null, location: null, code: null }
  }
  if (!fence) throw new HttpError(422, "geofence_inactive")
  const lat = finite(data.lat, -90, 90)
  const lng = finite(data.lng, -180, 180)
  const accuracyMeters = finite(data.accuracyMeters, Number.MIN_VALUE, 100_000)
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
    return {
      source,
      disposition: "rejected",
      flagged: true,
      distanceMeters: null,
      accuracyMeters,
      location: null,
      code: "location_inaccurate",
    }
  }
  if (!verdict.ok) {
    return {
      source,
      disposition: "rejected",
      flagged: true,
      distanceMeters: verdict.distanceMeters,
      accuracyMeters,
      location: null,
      code: "outside_geofence",
    }
  }
  return {
    source,
    disposition: verdict.disposition,
    flagged: verdict.flagged,
    distanceMeters: verdict.distanceMeters,
    accuracyMeters,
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
  accuracyMeters: number | null
  reason: string | null
  durationStatus?: "auto_closed"
  correctsLogId: string | null
  correctedAt: Timestamp | null
  note: string | null
  actorId: string
  /** Present only when a location fix is stored. */
  fix: { lat: number; lng: number; accuracyMeters: number } | null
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
    accuracyMeters: input.accuracyMeters,
    reason: input.reason,
    ...(input.durationStatus ? { durationStatus: input.durationStatus } : {}),
    correctsLogId: input.correctsLogId,
    correctedAt: input.correctedAt,
    note: input.note,
    ...(input.fix
      ? { consent: { granted: true, purpose: CONSENT_PURPOSE, at: input.at, grantedBy: input.actorId } }
      : {}),
    immutable: true,
    classification: CLASSIFICATION,
    actorId: input.actorId,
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
    unknownDuration: row.reason === "open_visit_expired" || row.durationStatus === "auto_closed",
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
    durationStatus: row.durationStatus,
    source: row.source,
    flagged: row.flagged,
    casesAttended: row.casesAttended,
    corrected: row.corrected,
    checkOutSource: row.checkOutSource,
  }
}

async function nextDayLogs(
  firmId: string,
  start: Timestamp,
  end: Timestamp,
  pageSize: number,
  cursor: QueryDocumentSnapshot | undefined
): Promise<{ facts: AttendanceFact[]; cursor: QueryDocumentSnapshot | undefined; full: boolean }> {
  let query = col(COURT_ATTENDANCE_LOGS_COLLECTION)
    .where("firmId", "==", firmId)
    .where("at", ">=", start)
    .where("at", "<", end)
    .orderBy("at", "asc")
    .limit(pageSize)
  if (cursor) query = query.startAfter(cursor)
  const snap = await query.get()
  const last = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined
  return { facts: snap.docs.map((doc) => factOf(doc.id, doc.data())), cursor: last, full: snap.size === pageSize }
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

/** Check-outs that fall after the civil day, still scoped to this firm. */
async function logsForVisits(firmId: string, visitIds: readonly string[]): Promise<AttendanceFact[]> {
  const ids = [...new Set(visitIds.filter((id) => id !== ""))]
  const found: AttendanceFact[] = []
  for (let i = 0; i < ids.length; i += IN_QUERY) {
    const chunk = ids.slice(i, i + IN_QUERY)
    const snap = await col(COURT_ATTENDANCE_LOGS_COLLECTION)
      .where("firmId", "==", firmId)
      .where("visitId", "in", chunk)
      .limit(MAX_ROWS)
      .get()
    for (const doc of snap.docs) found.push(factOf(doc.id, doc.data()))
  }
  return found
}

function stillOpen(facts: readonly AttendanceFact[]): string[] {
  const kinds = new Map<string, Set<string>>()
  for (const fact of facts) {
    if (!fact.visitId || fact.disposition === "rejected" || fact.kind === "correction") continue
    const set = kinds.get(fact.visitId) ?? new Set<string>()
    set.add(fact.kind)
    kinds.set(fact.visitId, set)
  }
  return [...kinds.entries()].filter(([, set]) => set.has("check_in") && !set.has("check_out")).map(([id]) => id)
}

const READ_CHUNK = 30

/**
 * The same matter wall as `decide("court.appearance.read")`: same firm, a member,
 * cleared for the classification, and not tombstoned. A missing or deleted matter is not visible.
 */
async function readableMatters(caller: Session["caller"], ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter((id) => id !== ""))]
  const visible = new Set<string>()
  const db = adminDb()
  for (let i = 0; i < unique.length; i += READ_CHUNK) {
    const chunk = unique.slice(i, i + READ_CHUNK)
    const [matters, tombs, members] = await Promise.all([
      db.getAll(...chunk.map((id) => db.collection("matters").doc(id))),
      db.getAll(...chunk.map((id) => db.collection(MATTER_TOMBSTONES).doc(id))),
      db.getAll(...chunk.map((id) => db.collection("matter_members").doc(`${id}_${caller.uid}`))),
    ])
    chunk.forEach((id, index) => {
      const data = matters[index].data()
      const deleted = isTombstoneFor(tombs[index].data(), caller.firmId, id)
      const matter = data
        ? { firmId: String(data.firmId ?? ""), classification: data.classification, deleted }
        : deleted
          ? { firmId: caller.firmId, classification: tombs[index].data()?.classification, deleted: true }
          : null
      const isMember = Boolean(matter && matter.firmId === caller.firmId && !deleted && members[index].exists)
      const decision = decide(
        { role: caller.role, firmId: caller.firmId, clearanceLevel: caller.clearanceLevel },
        "court.appearance.read",
        matter,
        isMember
      )
      if (decision.allow) visible.add(id)
    })
  }
  return visible
}

async function visibleAppearances(caller: Session["caller"], items: AppearanceFact[]): Promise<AppearanceFact[]> {
  const visible = await readableMatters(caller, items.map((item) => item.matterId))
  return items.filter((item) => visible.has(item.matterId))
}

async function visibleVisits<T extends { casesAttended: readonly string[] }>(caller: Session["caller"], visits: T[]): Promise<T[]> {
  const visible = await readableMatters(caller, visits.flatMap((visit) => visit.casesAttended))
  const kept: T[] = []
  for (const visit of visits) {
    if (visit.casesAttended.length === 0) {
      kept.push(visit)
      continue
    }
    const cases = visit.casesAttended.filter((id) => visible.has(id))
    if (cases.length === 0) continue
    kept.push({ ...visit, casesAttended: cases })
  }
  return kept
}

function mergeFacts(groups: readonly (readonly AttendanceFact[])[]): AttendanceFact[] {
  const byId = new Map<string, AttendanceFact>()
  for (const group of groups) for (const fact of group) byId.set(fact.logId, fact)
  return [...byId.values()]
}

function openId(firmId: string, advocateId: string, courtKey: string): string {
  return openVisitDocId(firmId, advocateId, courtKey)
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
    const scheduledMs = zonedMs(scheduledRaw)
    await requirePermission(caller, "court.appearance.write", matterId)
    const holder = await advocateOf(caller, { ...data, advocateId: data.briefHolderId ?? caller.uid, initials: data.briefHolderInitials ?? data.initials })
    await requireHolderOnMatter(caller, holder.advocateId, matterId)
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
    await requireHolderOnMatter(caller, holder.advocateId, String(existing.row.matterId))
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
      const prior = Array.isArray(fresh.outcomes) ? fresh.outcomes : []
      tx.update(col(COURT_APPEARANCES_COLLECTION).doc(appearanceId), {
        outcomes: [
          ...prior,
          { outcome, appearedById: appeared.advocateId, appearedByInitials: appeared.initials, at, actorId: caller.uid },
        ],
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

/**
 * Read scheduled appearances until the caller has a full page of rows they may see,
 * or the range is exhausted. A first page of hidden rows does not drop a later
 * visible row, and it does not report the page as cut when nothing visible remains.
 */
async function visibleAppearancePage(
  caller: Session["caller"],
  start: Timestamp,
  end: Timestamp
): Promise<{ items: AppearanceFact[]; truncated: boolean }> {
  const limit = rowLimit()
  const kept: AppearanceFact[] = []
  let cursor: QueryDocumentSnapshot | undefined
  for (;;) {
    let query = col(COURT_APPEARANCES_COLLECTION)
      .where("firmId", "==", caller.firmId)
      .where("scheduledAt", ">=", start)
      .where("scheduledAt", "<", end)
      .orderBy("scheduledAt", "asc")
      .limit(limit)
    if (cursor) query = query.startAfter(cursor)
    const snap = await query.get()
    if (snap.empty) break
    cursor = snap.docs[snap.docs.length - 1]
    const visible = await visibleAppearances(
      caller,
      snap.docs.map((doc) => appearanceFact(doc.id, doc.data()))
    )
    kept.push(...visible)
    if (kept.length > limit || snap.size < limit) break
  }
  const truncated = kept.length > limit
  return { items: truncated ? kept.slice(0, limit) : kept, truncated }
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
    const page = await visibleAppearancePage(caller, range.start, range.end)
    await audit.allow()
    return { from: range.from, to: range.to, days: calendarOf(page.items), truncated: page.truncated }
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
    const page = await visibleAppearancePage(caller, range.start, range.end)
    await audit.allow()
    return { from: range.from, to: range.to, ...coverageOf(page.items), truncated: page.truncated }
  },
}

async function loadFence(firmId: string, courtKey: string): Promise<GeofenceRow | null> {
  const row = (await col(COURT_GEOFENCES_COLLECTION).doc(fenceId(firmId, courtKey)).get()).data()
  if (row && row.firmId !== firmId) return null
  return readFence(row)
}

function stageLocation(
  tx: Transaction,
  logId: string,
  firmId: string,
  at: Timestamp,
  point: { lat: number; lng: number; accuracyMeters: number },
  kind: Move,
  matterIds: readonly string[]
) {
  tx.create(col(COURT_ATTENDANCE_LOCATIONS_COLLECTION).doc(logId), {
    firmId,
    logId,
    kind,
    matterId: matterIds[0] ?? null,
    matterIds: [...matterIds],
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
    const decision = asSelfOrProxy(caller.uid, advocate.advocateId, decideMove(data, fence))
    const atMs = nowOf(session)
    const at = Timestamp.fromMillis(atMs)
    const logId = randomUUID()
    const visitId = decision.disposition === "rejected" ? null : randomUUID()
    const court = fence?.name ?? courtKey
    const matterId = matterIds[0] ?? null
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const pointer = col(COURT_OPEN_VISITS_COLLECTION).doc(openId(caller.firmId, advocate.advocateId, courtKey))
    await adminDb().runTransaction(async (tx) => {
      const open = await tx.get(pointer)
      let expiredVisitId: string | null = null
      let expiredIn: Timestamp | null = null
      let expiredCases: string[] = []
      // A pointer whose visit is gone, or already closed, is replaced. tx.create would fail on the existing doc.
      const replacePointer = decision.disposition !== "rejected" && open.exists
      if (replacePointer) {
        const oldVisitId = open.get("visitId")
        const oldRef = typeof oldVisitId === "string" ? col(COURT_VISITS_COLLECTION).doc(oldVisitId) : null
        const oldVisit = oldRef ? (await tx.get(oldRef)).data() : undefined
        // The visit was purged and the pointer was left behind. The advocate is not checked in.
        if (!oldVisit || oldVisit.firmId !== caller.firmId || oldVisit.outTime) {
          expiredVisitId = null
        } else {
          const inMs = oldVisit.inTime instanceof Timestamp ? oldVisit.inTime.toMillis() : null
          if (inMs === null || atMs - inMs < OPEN_VISIT_MAX_MS) throw new HttpError(409, "already_checked_in")
          expiredVisitId = oldVisitId as string
          expiredIn = oldVisit.inTime as Timestamp
          expiredCases = Array.isArray(oldVisit.casesAttended)
            ? oldVisit.casesAttended.filter((item: unknown): item is string => typeof item === "string")
            : []
        }
      }
      const reason = decision.code ?? "ok"
      if (decision.disposition === "rejected") await audit.stage(tx, "deny", reason, { effect: true })
      else await audit.stage(tx, "allow", reason, { effect: true })
      if (expiredVisitId && expiredIn) {
        // The close is noticed now. The duration was not measured, so it is not recorded as 18 hours.
        const expiryMs = atMs
        const expiryAt = at
        const expiryLogId = randomUUID()
        tx.create(
          col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(expiryLogId),
          logDoc({
            firmId: caller.firmId,
            logId: expiryLogId,
            visitId: expiredVisitId,
            advocateId: advocate.advocateId,
            initials: advocate.initials,
            courtKey,
            court,
            matterId: expiredCases[0] ?? null,
            casesAttended: expiredCases,
            kind: "check_out",
            source: "manual",
            disposition: "flagged",
            flagged: true,
            at: expiryAt,
            dayKey: pktDayKey(expiryMs),
            distanceMeters: null,
            accuracyMeters: null,
            reason: "open_visit_expired",
            durationStatus: "auto_closed",
            correctsLogId: null,
            correctedAt: null,
            note: null,
            actorId: caller.uid,
            fix: null,
          })
        )
        tx.update(col(COURT_VISITS_COLLECTION).doc(expiredVisitId), {
          outTime: expiryAt,
          durationMins: null,
          durationStatus: "auto_closed",
          checkOutLogId: expiryLogId,
          flagged: true,
        })
      }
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
          matterId,
          casesAttended: matterIds,
          kind: "check_in",
          source: decision.source,
          disposition: decision.disposition,
          flagged: decision.flagged,
          at,
          dayKey: pktDayKey(atMs),
          distanceMeters: decision.distanceMeters,
          accuracyMeters: decision.accuracyMeters,
          reason: decision.code,
          correctsLogId: null,
          correctedAt: null,
          note: null,
          actorId: caller.uid,
          fix: decision.location,
        })
      )
      if (decision.disposition !== "rejected" && decision.location) {
        stageLocation(tx, logId, caller.firmId, at, decision.location, "check_in", matterIds)
      }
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
        const pointerRow = {
          firmId: caller.firmId,
          advocateId: advocate.advocateId,
          courtKey,
          visitId,
          classification: CLASSIFICATION,
        }
        if (replacePointer) tx.set(pointer, pointerRow)
        else tx.create(pointer, pointerRow)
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
    const decision = asSelfOrProxy(caller.uid, advocate.advocateId, decideMove(data, fence))
    const atMs = nowOf(session)
    const at = Timestamp.fromMillis(atMs)
    const logId = randomUUID()
    const court = fence?.name ?? courtKey
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const pointerRef = col(COURT_OPEN_VISITS_COLLECTION).doc(openId(caller.firmId, advocate.advocateId, courtKey))
    const closed = await adminDb().runTransaction(async (tx) => {
      const pointer = await tx.get(pointerRef)
      const visitId = pointer.data()?.visitId
      const visitRef = typeof visitId === "string" ? col(COURT_VISITS_COLLECTION).doc(visitId) : null
      const visit = visitRef ? (await tx.get(visitRef)).data() : undefined
      const openVisit = Boolean(visit && visit.firmId === caller.firmId && !visit.outTime && pointer.data()?.firmId === caller.firmId)
      if (decision.disposition !== "rejected" && !openVisit) {
        // The pointer names a visit that is gone or already closed. Clear it, then refuse the check-out.
        if (pointer.exists) {
          tx.delete(pointerRef)
          // The delete commits, then the route answers not_checked_in. An effect marker would
          // replace that answer with idempotency_effect_committed.
          await audit.stage(tx, "deny", "not_checked_in")
          return { missing: true as const }
        }
        throw new HttpError(409, "not_checked_in")
      }
      const inMs = visit?.inTime instanceof Timestamp ? visit.inTime.toMillis() : atMs
      if (decision.disposition !== "rejected" && atMs < inMs) throw new HttpError(422, "time_order")
      const late = decision.disposition !== "rejected" && atMs - inMs > OPEN_VISIT_MAX_MS
      const flagged = decision.flagged || late
      const disposition = decision.disposition === "accepted" && late ? "flagged" : decision.disposition
      const mins = durationMins(inMs, atMs)
      const cases = matterIds.length > 0 ? matterIds : Array.isArray(visit?.casesAttended) ? (visit.casesAttended as string[]) : []
      if (decision.disposition === "rejected") await audit.stage(tx, "deny", decision.code ?? "ok", { effect: true })
      else await audit.stage(tx, "allow", decision.code ?? "ok", { effect: true })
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
          disposition,
          flagged,
          at,
          dayKey: pktDayKey(atMs),
          distanceMeters: decision.distanceMeters,
          accuracyMeters: decision.accuracyMeters,
          reason: decision.code,
          correctsLogId: null,
          correctedAt: null,
          note: null,
          actorId: caller.uid,
          fix: decision.location,
        })
      )
      if (decision.disposition !== "rejected" && decision.location) {
        stageLocation(tx, logId, caller.firmId, at, decision.location, "check_out", cases)
      }
      if (decision.disposition !== "rejected" && visitRef) {
        tx.update(visitRef, {
          outTime: at,
          durationMins: mins,
          durationStatus: "known",
          checkOutLogId: logId,
          flagged: visit?.flagged === true || flagged,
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
      return {
        missing: false as const,
        visitId: decision.disposition === "rejected" ? null : (visitId as string),
        durationMins: mins,
        cases,
        flagged,
        disposition,
      }
    })
    audit.committed()
    if (closed.missing) throw new HttpError(409, "not_checked_in")
    if (decision.code) throw new HttpError(422, decision.code)
    return {
      visitId: closed.visitId,
      logId,
      advocateId: advocate.advocateId,
      courtKey,
      outTime: iso(atMs),
      durationMins: closed.durationMins,
      disposition: closed.disposition,
      flagged: closed.flagged,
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
      const ms = zonedMs(data.correctedAt)
      if (ms > nowOf(session)) throw new HttpError(422, "corrected_at_in_future")
      correctedAt = Timestamp.fromMillis(ms)
    }
    const originalLogId = data.logId
    const originalRef = col(COURT_ATTENDANCE_LOGS_COLLECTION).doc(originalLogId)
    const preview = (await originalRef.get()).data()
    if (!preview || preview.firmId !== caller.firmId) throw notFound()
    const linked = linkedMatterIds(preview)
    if (linked.length === 0) await requirePermission(caller, "court.attendance.correct")
    else for (const matterId of linked) await requirePermission(caller, "court.attendance.correct", matterId)
    const logId = randomUUID()
    audit.target = `${COURT_ATTENDANCE_LOGS_COLLECTION}/${logId}`
    const at = Timestamp.fromMillis(nowOf(session))
    const saved = await adminDb().runTransaction(async (tx) => {
      const original = (await tx.get(originalRef)).data()
      if (!original || original.firmId !== caller.firmId) throw notFound()
      if (original.kind === "correction") throw new HttpError(422, "cannot_correct_correction")
      if (correctedAt && typeof original.visitId === "string") {
        const siblings = await tx.get(
          col(COURT_ATTENDANCE_LOGS_COLLECTION).where("firmId", "==", caller.firmId).where("visitId", "==", original.visitId).limit(MAX_ROWS)
        )
        const effective = applyCorrections(siblings.docs.map((doc) => factOf(doc.id, doc.data())))
        const newMs = correctedAt.toMillis()
        if (original.kind === "check_out") {
          const arrived = effective.find((row) => row.kind === "check_in")
          if (arrived && newMs < arrived.atMs) throw new HttpError(422, "time_order")
        }
        if (original.kind === "check_in") {
          const left = effective.find((row) => row.kind === "check_out")
          if (left && newMs > left.atMs) throw new HttpError(422, "time_order")
        }
      }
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
        accuracyMeters: null,
        reason: null,
        correctsLogId: originalLogId,
        correctedAt,
        note,
        actorId: caller.uid,
        fix: null,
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
    const inMs = visit.inTime instanceof Timestamp ? visit.inTime.toMillis() : null
    const outMs = visit.outTime instanceof Timestamp ? visit.outTime.toMillis() : null
    const named = row
      ? [...row.casesAttended]
      : Array.isArray(visit.casesAttended)
        ? visit.casesAttended.filter((item): item is string => typeof item === "string")
        : []
    if (typeof visit.matterId === "string" && visit.matterId !== "" && !named.includes(visit.matterId)) named.push(visit.matterId)
    const [kept] = await visibleVisits(caller, [{ casesAttended: named }])
    if (named.length > 0 && !kept) throw notFound()
    await audit.allow()
    const cases = kept ? [...kept.casesAttended] : []
    if (row) return { ...visitView(row), casesAttended: cases }
    return {
      visitId: data.visitId,
      advocateId: visit.advocateId ?? null,
      initials: visit.initials ?? "",
      courtKey: visit.courtKey ?? "",
      court: visit.court ?? "",
      inTime: inMs === null ? null : iso(inMs),
      outTime: outMs === null ? null : iso(outMs),
      durationMins: typeof visit.durationMins === "number" ? visit.durationMins : null,
      durationStatus: visit.durationStatus === "auto_closed" ? "auto_closed" : outMs === null ? null : "known",
      source: visit.source === "manual" ? "manual" : "geofence",
      checkOutSource: null,
      flagged: visit.flagged === true,
      casesAttended: cases,
      corrected: false,
    }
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
    const dayStart = pktDayStartMs(date)
    const dayEnd = pktDayEndMs(date)
    const start = Timestamp.fromMillis(dayStart)
    const end = Timestamp.fromMillis(dayEnd)
    const limit = rowLimit()
    const movements: AttendanceFact[] = []
    let cursor: QueryDocumentSnapshot | undefined
    let shown: ReturnType<typeof visitsFromLogs> = []
    let truncated = false
    for (;;) {
      const page = await nextDayLogs(caller.firmId, start, end, limit, cursor)
      cursor = page.cursor
      movements.push(...page.facts)
      const corrections = await correctionsFor(
        caller.firmId,
        movements.filter((fact) => fact.kind !== "correction").map((fact) => fact.logId)
      )
      let facts = mergeFacts([movements, corrections])
      const later = await logsForVisits(caller.firmId, stillOpen(facts))
      const laterCorrections = await correctionsFor(
        caller.firmId,
        later.filter((fact) => fact.kind !== "correction").map((fact) => fact.logId)
      )
      facts = mergeFacts([facts, later, laterCorrections])
      const visits = await visibleVisits(
        caller,
        visitsFromLogs(facts).filter((visit) => visit.inMs !== null && visit.inMs >= dayStart && visit.inMs < dayEnd)
      )
      if (visits.length > limit) {
        truncated = true
        shown = visits.slice(0, limit)
        break
      }
      shown = visits
      if (!page.full) break
    }
    const byAdvocate = new Map<string, { advocateId: string; initials: string; visits: ReturnType<typeof visitView>[] }>()
    for (const visit of shown) {
      const bucket = byAdvocate.get(visit.advocateId) ?? { advocateId: visit.advocateId, initials: visit.initials, visits: [] }
      bucket.visits.push(visitView(visit))
      byAdvocate.set(visit.advocateId, bucket)
    }
    await audit.allow()
    return {
      date,
      rows: [...byAdvocate.values()].sort((a, b) => a.advocateId.localeCompare(b.advocateId)),
      truncated,
    }
  },
}
