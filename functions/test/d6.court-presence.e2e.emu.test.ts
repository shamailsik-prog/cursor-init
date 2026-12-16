import { Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

/**
 * Module 41 / L2.1 through the HTTP router on the Auth and Firestore emulators.
 * Synthetic firm only. No SMS and no court transmission.
 */

type Member = { uid: string; token: string }
type CheckIn = { visitId: string; logId: string; disposition: string; flagged: boolean }
type CheckOut = { visitId: string; logId: string; durationMins: number }
type Report = { date: string; rows: Array<{ visits: Array<Record<string, unknown>> }> }

const IN = Date.parse("2026-07-07T04:42:00.000Z")
const OUT = Date.parse("2026-07-07T08:15:00.000Z")
let nowMs = IN

const upsert = viaApi<{ geofenceId: string }>("upsertCourtGeofence", { now: () => nowMs })
const assign = viaApi<{ appearanceId: string }>("assignAppearance", { now: () => nowMs })
const outcome = viaApi<{ appearanceId: string; outcome: string }>("recordHearingOutcome", { now: () => nowMs })
const calendar = viaApi<{ days: Array<{ date: string; items: unknown[] }> }>("listAppearances")
const coverage = viaApi<{ hearings: number; uncovered: number; byLawyer: Array<{ advocateId: string; appeared: number }> }>("getCoverageStats")
const checkIn = viaApi<CheckIn>("checkIn", { now: () => nowMs })
const checkOut = viaApi<CheckOut>("checkOut", { now: () => nowMs })
const correct = viaApi<{ logId: string; correctsLogId: string }>("correctAttendance", { now: () => nowMs })
const report = viaApi<Report>("getAttendanceReport")
const visitReport = viaApi<{ durationMins: number; visitId: string }>("getVisitReport")

const claims = (firmId: string, role: string) => ({ firmId, role, clearanceLevel: "privileged-restricted" })
const send = <T>(api: (c: never) => Promise<T>, firmId: string, m: Member, data: Record<string, unknown>) =>
  api({ token: m.token, data: { firmId, ...data } } as never)

const fenceBody = (courtKey: string, extra: Record<string, unknown> = {}) => ({
  courtKey,
  name: "City Courts",
  lat: 24.856,
  lng: 67.011,
  radiusMeters: 200,
  accuracyMaxMeters: 50,
  outOfFence: "reject",
  active: true,
  ...extra,
})

const point = (extra: Record<string, unknown> = {}) => ({
  lat: 24.856,
  lng: 67.011,
  accuracyMeters: 10,
  locationConsent: true,
  source: "geofence",
  initials: "SS",
  ...extra,
})

describe.skipIf(!EMULATORS)("court presence over the emulators", () => {
  it("records a fenced visit, rejects an out-of-fence fix, and keeps the log append-only", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Presence", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      classification: "internal",
      title: "Synthetic recovery",
      stage: "pre_filing",
      status: "open",
      createdAt: Timestamp.now(),
    })
    const mint = async (role: string, member = true): Promise<Member> => {
      const m = await mintIdToken(claims(firmId, role))
      if (member) {
        await adminDb().collection("matter_members").doc(`${matterId}_${m.uid}`).set({ firmId, matterId, userId: m.uid, classification: "internal" })
      }
      return m
    }
    const partner = await mint("partner")
    const associate = await mint("associate")
    const intern = await mint("intern")
    const client = await mint("client")
    const outsider = await mint("partner", false)
    const other = await mintIdToken(claims(uniq("firm"), "partner"))

    await send(upsert, firmId, partner, fenceBody("city-courts"))
    const logsBefore = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).size
    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", locationConsent: false }))).rejects.toMatchObject({
      status: 422,
      code: "location_consent_required",
    })
    expect((await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).size).toBe(logsBefore)
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(0)

    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", lat: 24.87 }))).rejects.toMatchObject({
      status: 422,
      code: "outside_geofence",
    })
    const rejected = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs.map((doc) => doc.data())
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toMatchObject({ disposition: "rejected", visitId: null, immutable: true })
    expect(rejected[0]).not.toHaveProperty("lat")
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(1)
    expect((await adminDb().collection("court_visits").where("firmId", "==", firmId).get()).size).toBe(0)

    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", accuracyMeters: 80 }))).rejects.toMatchObject({
      status: 422,
      code: "location_inaccurate",
    })

    nowMs = IN
    const arrived = await send(checkIn, firmId, partner, point({ courtKey: "city-courts", matterIds: [matterId] }))
    expect(arrived.visitId).toEqual(expect.any(String))
    expect(JSON.stringify(arrived)).not.toMatch(/"lat"|"lng"/)
    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))).rejects.toMatchObject({ status: 409, code: "already_checked_in" })

    nowMs = OUT
    const left = await send(checkOut, firmId, partner, point({ courtKey: "city-courts" }))
    expect(left.durationMins).toBe(213)
    expect(left.visitId).toBe(arrived.visitId)
    const visit = (await adminDb().collection("court_visits").doc(arrived.visitId).get()).data()
    expect(visit?.durationMins).toBe(213)
    const pointerId = `${firmId}__${partner.uid}__city-courts`
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).exists).toBe(false)
    const events = (await adminDb().collection("court_presence_events").where("firmId", "==", firmId).get()).docs.map((doc) => doc.data())
    expect(events.map((row) => row.type).sort()).toEqual(["court.checkin", "court.checkout"])
    expect(events.every((row) => row.transmit === "none")).toBe(true)

    const originalAt = (await adminDb().collection("court_attendance_logs").doc(arrived.logId).get()).data()?.at
    const fixed = await send(correct, firmId, partner, {
      logId: arrived.logId,
      note: "Clock was five minutes fast",
      correctedAt: new Date(IN + 5 * 60_000).toISOString(),
    })
    expect(fixed.correctsLogId).toBe(arrived.logId)
    expect(fixed.logId).not.toBe(arrived.logId)
    expect((await adminDb().collection("court_attendance_logs").doc(arrived.logId).get()).data()?.at).toEqual(originalAt)
    await expect(send(correct, firmId, partner, { logId: fixed.logId, note: "Again" })).rejects.toMatchObject({
      status: 422,
      code: "cannot_correct_correction",
    })

    const day = await send(report, firmId, partner, { date: "2026-07-07" })
    expect(JSON.stringify(day)).not.toMatch(/"lat"|"lng"/)
    expect(day.rows.some((row) => row.visits.some((visitRow) => visitRow.durationMins === 208))).toBe(true)

    nowMs = OUT + 8 * 24 * 60 * 60 * 1000
    await send(correct, firmId, partner, {
      logId: left.logId,
      note: "Left thirty minutes earlier",
      correctedAt: new Date(OUT - 30 * 60_000).toISOString(),
    })
    const amended = await send(report, firmId, partner, { date: "2026-07-07" })
    expect(amended.rows.some((row) => row.visits.some((visitRow) => visitRow.durationMins === 178))).toBe(true)
    expect(await send(visitReport, firmId, partner, { visitId: arrived.visitId })).toMatchObject({ visitId: arrived.visitId, durationMins: 178 })

    const assigned = await send(assign, firmId, partner, {
      matterId,
      court: "City Courts",
      courtKey: "city-courts",
      bench: "SB-I",
      scheduledAt: "2026-07-07T04:30:00.000Z",
      briefHolderInitials: "SS",
    })
    await send(outcome, firmId, partner, {
      appearanceId: assigned.appearanceId,
      outcome: "Adjourned to a date to be fixed",
      appearedById: associate.uid,
      appearedByInitials: "AK",
    })
    const days = await send(calendar, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
    expect(days.days[0]?.date).toBe("2026-07-07")
    const stats = await send(coverage, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
    expect(stats.hearings).toBe(1)
    expect(stats.uncovered).toBe(0)
    expect(stats.byLawyer.find((row) => row.advocateId === partner.uid)?.appeared).toBe(0)
    expect(stats.byLawyer.find((row) => row.advocateId === associate.uid)?.appeared).toBe(1)

    await expect(send(assign, firmId, intern, { matterId, court: "City Courts", bench: "SB-I", scheduledAt: "2026-07-07T04:30:00.000Z", briefHolderInitials: "IN" })).rejects.toMatchObject({
      status: 403,
      code: "role_not_permitted",
    })
    await expect(send(checkIn, firmId, client, point({ courtKey: "city-courts" }))).rejects.toMatchObject({ status: 403, code: "client_denied" })
    await expect(
      send(assign, firmId, outsider, { matterId, court: "City Courts", bench: "SB-I", scheduledAt: "2026-07-07T04:30:00.000Z", briefHolderInitials: "OS" })
    ).rejects.toMatchObject({ status: 403, code: "not_member" })
    await expect(send(report, firmId, { uid: other.uid, token: other.token }, { date: "2026-07-07" })).rejects.toMatchObject({
      status: 403,
      code: "firm_mismatch",
    })

    await send(upsert, firmId, partner, fenceBody("flag-court", { outOfFence: "flag" }))
    const flagged = await send(checkIn, firmId, partner, point({ courtKey: "flag-court", lat: 24.87 }))
    expect(flagged.flagged).toBe(true)
    const manual = await send(checkIn, firmId, partner, { courtKey: "manual-court", source: "manual", gpsUnavailable: true, locationConsent: true, initials: "SS" })
    expect(manual.disposition).toBe("flagged")
    const manualLog = (await adminDb().collection("court_attendance_logs").doc(manual.logId).get()).data()
    expect(manualLog).not.toHaveProperty("lat")
    expect((await adminDb().collection("court_attendance_locations").doc(manual.logId).get()).exists).toBe(false)
  }, 60_000)
})
