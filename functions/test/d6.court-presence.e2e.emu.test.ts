import { Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { OPEN_VISIT_MAX_MS } from "@/lib/court-presence/time"
import { adminDb } from "../src/admin"
import { courtPresenceTestSeam } from "../src/d6/courtPresence/ops"
import { ROUTES, createRouter } from "../src/http/router"
import { enqueueJob } from "../src/p2/enqueue"
import { runJobTask } from "../src/p2/worker"
import { inventory, storeKey } from "../src/retention/config"
import { purgeCourtVisits, sagaInternals } from "../src/retention/saga"
import { viaApi } from "./api"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import { FakeClock, testDeps } from "./jobs"

/**
 * Module 41 / L2.1 through the HTTP router on the Auth and Firestore emulators.
 * Synthetic firm only. No SMS and no court transmission.
 */

type Member = { uid: string; token: string }
type CheckIn = { visitId: string; logId: string; disposition: string; flagged: boolean; advocateId?: string; source?: string }
type CheckOut = { visitId: string; logId: string; durationMins: number; flagged?: boolean; source?: string }
type Report = { date: string; rows: Array<{ visits: Array<Record<string, unknown>> }> }

const IN = Date.parse("2026-07-07T04:42:00.000Z")
const OUT = Date.parse("2026-07-07T08:15:00.000Z")
let nowMs = IN

const upsert = viaApi<{ geofenceId: string }>("upsertCourtGeofence", { now: () => nowMs })
const assign = viaApi<{ appearanceId: string; briefHolderId: string }>("assignAppearance", { now: () => nowMs })
const brief = viaApi<{ appearanceId: string; briefHolderId: string }>("recordBriefHolder", { now: () => nowMs })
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
  it("records a fenced visit, rejects an out-of-fence fix, and audits the refusal as deny", async () => {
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
    const mint = async (role: string, member = true, clearance?: string): Promise<Member> => {
      const m = await mintIdToken({ ...claims(firmId, role), ...(clearance ? { clearanceLevel: clearance } : {}) })
      await adminDb().collection("users").doc(m.uid).set({ initials: role === "associate" ? "AK" : "SS" }, { merge: true })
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
    const rejectedDocs = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs
    const rejected = rejectedDocs.map((doc) => doc.data())
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toMatchObject({ disposition: "rejected", visitId: null, immutable: true, reason: "outside_geofence", accuracyMeters: 10 })
    expect(typeof rejected[0].distanceMeters).toBe("number")
    expect(rejected[0]).not.toHaveProperty("lat")
    expect(rejected[0]).not.toHaveProperty("lng")
    expect(rejected[0]).not.toHaveProperty("consent")
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(0)
    expect((await adminDb().collection("court_visits").where("firmId", "==", firmId).get()).size).toBe(0)
    const refusal = await adminDb().collection("audit_log").where("target", "==", `court_attendance_logs/${rejectedDocs[0].id}`).get()
    expect(refusal.docs.map((doc) => doc.get("decision"))).toEqual(["deny"])

    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", accuracyMeters: 80 }))).rejects.toMatchObject({
      status: 422,
      code: "location_inaccurate",
    })
    const coarse = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs
      .map((doc) => doc.data())
      .find((row) => row.reason === "location_inaccurate")
    expect(coarse).toMatchObject({ accuracyMeters: 80, distanceMeters: null })
    expect(coarse).not.toHaveProperty("lat")
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(0)

    nowMs = IN
    const arrived = await send(checkIn, firmId, partner, point({ courtKey: "city-courts", matterIds: [matterId] }))
    expect(arrived.visitId).toEqual(expect.any(String))
    const arrivedLog = (await adminDb().collection("court_attendance_logs").doc(arrived.logId).get()).data()
    expect(arrivedLog?.consent).toMatchObject({ granted: true, grantedBy: partner.uid })
    expect((await adminDb().collection("court_attendance_locations").doc(arrived.logId).get()).exists).toBe(true)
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
      appearedByInitials: "ZZ",
    })
    await send(outcome, firmId, partner, {
      appearanceId: assigned.appearanceId,
      outcome: "Order reserved",
      appearedById: associate.uid,
      appearedByInitials: "QQ",
    })
    const storedAppearance = (await adminDb().collection("court_appearances").doc(assigned.appearanceId).get()).data()
    expect(storedAppearance?.briefHolderInitials).toBe("SS")
    expect(storedAppearance?.appearedByInitials).toBe("AK")
    expect(storedAppearance?.outcome).toBe("Order reserved")
    expect(storedAppearance?.outcomes?.map((entry: { outcome: string }) => entry.outcome)).toEqual([
      "Adjourned to a date to be fixed",
      "Order reserved",
    ])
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
    const manual = await send(checkIn, firmId, partner, { courtKey: "manual-court", source: "manual", gpsUnavailable: true, locationConsent: true, initials: "ZZ" })
    expect(manual.disposition).toBe("flagged")
    const manualLog = (await adminDb().collection("court_attendance_logs").doc(manual.logId).get()).data()
    expect(manualLog).not.toHaveProperty("lat")
    expect(manualLog).not.toHaveProperty("consent")
    expect(manualLog?.initials).toBe("SS")
    expect((await adminDb().collection("court_attendance_locations").doc(manual.logId).get()).exists).toBe(false)
    nowMs += 60_000
    const manualOut = await send(checkOut, firmId, partner, { courtKey: "manual-court", source: "manual", gpsUnavailable: true, locationConsent: true })
    expect(manualOut).toMatchObject({ flagged: true, source: "manual" })
    const manualDay = await send(report, firmId, partner, { date: "2026-07-15" })
    expect(JSON.stringify(manualDay)).toContain('"checkOutSource":"manual"')
    expect((await adminDb().collection("court_attendance_locations").doc(manualOut.logId).get()).exists).toBe(false)

    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", accuracyMeters: 0 }))).rejects.toMatchObject({ status: 400 })
    await expect(send(assign, firmId, partner, { matterId, court: "City Courts", bench: "SB-I", scheduledAt: "2026-07-07T09:30" })).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      send(correct, firmId, partner, { logId: left.logId, note: "Tomorrow", correctedAt: new Date(nowMs + 86_400_000).toISOString() })
    ).rejects.toMatchObject({ status: 422, code: "corrected_at_in_future" })
    await expect(
      send(correct, firmId, partner, { logId: left.logId, note: "Before arrival", correctedAt: new Date(IN - 60_000).toISOString() })
    ).rejects.toMatchObject({ status: 422, code: "time_order" })
  }, 60_000)

  it("hides a restricted matter from a non-member, an under-cleared intern and a deleted matter", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Wall", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const openId = uniq("matter")
    const sealedId = uniq("matter")
    await adminDb().collection("matters").doc(openId).set({ firmId, classification: "internal", title: "Open file", stage: "pre_filing", status: "open" })
    await adminDb().collection("matters").doc(sealedId).set({
      firmId,
      classification: "privileged-restricted",
      title: "Sealed file",
      stage: "pre_filing",
      status: "open",
    })
    const mint = async (role: string, clearance = "privileged-restricted"): Promise<Member> => {
      const m = await mintIdToken({ firmId, role, clearanceLevel: clearance })
      await adminDb().collection("users").doc(m.uid).set({ initials: "SS" }, { merge: true })
      return m
    }
    const partner = await mint("partner")
    const associate = await mint("associate")
    const intern = await mint("intern", "internal")
    const clerk = await mint("clerk")
    for (const uid of [partner.uid, associate.uid, intern.uid, clerk.uid]) {
      await adminDb().collection("matter_members").doc(`${openId}_${uid}`).set({ firmId, matterId: openId, userId: uid })
    }
    await adminDb().collection("matter_members").doc(`${sealedId}_${partner.uid}`).set({ firmId, matterId: sealedId, userId: partner.uid })
    await adminDb().collection("matter_members").doc(`${sealedId}_${intern.uid}`).set({ firmId, matterId: sealedId, userId: intern.uid })
    const when = "2026-07-07T04:30:00.000Z"
    await send(assign, firmId, partner, { matterId: openId, court: "City Courts", bench: "SB-I", scheduledAt: when })
    const sealed = await send(assign, firmId, partner, { matterId: sealedId, court: "Sealed Court", bench: "Sealed Bench", scheduledAt: when })
    await send(outcome, firmId, partner, { appearanceId: sealed.appearanceId, outcome: "Sealed order on the privileged file" })
    nowMs = IN
    const sealedVisit = await send(checkIn, firmId, partner, point({ courtKey: "sealed-yard", source: "manual", gpsUnavailable: true, matterIds: [sealedId] }))
    nowMs = OUT
    await send(checkOut, firmId, partner, { courtKey: "sealed-yard", source: "manual", gpsUnavailable: true, locationConsent: true })
    const leak = ["Sealed order on the privileged file", "Sealed Bench", "Sealed Court", sealedId, "sealed-yard"]
    const body = async (who: Member) => {
      const days = await send(calendar, firmId, who, { from: "2026-07-07", to: "2026-07-07" })
      const stats = await send(coverage, firmId, who, { from: "2026-07-07", to: "2026-07-07" })
      const day = await send(report, firmId, who, { date: "2026-07-07" })
      const one = await send(visitReport, firmId, who, { visitId: sealedVisit.visitId }).catch((err: { code?: string }) => err)
      return JSON.stringify({ days, stats, day, one })
    }
    const partnerView = await body(partner)
    for (const marker of leak) expect(partnerView).toContain(marker)
    for (const who of [associate, intern, clerk]) {
      const seen = await body(who)
      for (const marker of leak) expect(seen).not.toContain(marker)
      expect(seen).toContain("City Courts")
    }
    await adminDb().collection("matter_tombstones").doc(sealedId).set({ firmId, matterId: sealedId, classification: "privileged-restricted" })
    const after = await body(partner)
    for (const marker of leak) expect(after).not.toContain(marker)
    expect(after).toContain("City Courts")
  }, 60_000)

  it("does not accept a geofence check-in made for someone else", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Proxy", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    const associate = await mintIdToken(claims(firmId, "associate"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await adminDb().collection("users").doc(associate.uid).set({ initials: "AK" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts", advocateId: associate.uid }))).rejects.toMatchObject({
      status: 422,
      code: "proxy_requires_manual",
    })
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(0)
    expect((await adminDb().collection("court_visits").where("firmId", "==", firmId).get()).size).toBe(0)
    const proxy = await send(checkIn, firmId, partner, {
      courtKey: "city-courts",
      advocateId: associate.uid,
      source: "manual",
      gpsUnavailable: true,
      locationConsent: true,
      lat: 24.856,
      lng: 67.011,
      accuracyMeters: 10,
    })
    expect(proxy).toMatchObject({ flagged: true, source: "manual", advocateId: associate.uid })
    const row = (await adminDb().collection("court_attendance_logs").doc(proxy.logId).get()).data()
    expect(row).toMatchObject({ actorId: partner.uid, advocateId: associate.uid, disposition: "flagged" })
    expect(row).not.toHaveProperty("lat")
    expect(row).not.toHaveProperty("consent")
    expect((await adminDb().collection("court_attendance_locations").doc(proxy.logId).get()).exists).toBe(false)
  }, 60_000)

  it("keeps another firm's logs out of the day, the correction and the visit", async () => {
    const firmA = uniq("firm")
    const firmB = uniq("firm")
    await adminDb().collection("firms").doc(firmA).set({ name: "A", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    await adminDb().collection("firms").doc(firmB).set({ name: "B", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmA, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmA, partner, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmA, partner, point({ courtKey: "city-courts" }))
    nowMs = IN + 3 * 24 * 60 * 60 * 1000
    const left = await send(checkOut, firmA, partner, point({ courtKey: "city-courts" }))
    const poisonAt = Timestamp.fromMillis(IN + 10 * 60_000)
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set({
      firmId: firmB,
      visitId: arrived.visitId,
      advocateId: "other-advocate",
      initials: "ZZ",
      courtKey: "other-firm-yard",
      court: "Other Firm Yard",
      kind: "check_out",
      source: "geofence",
      disposition: "accepted",
      flagged: false,
      at: poisonAt,
      dayKey: "2026-07-07",
      casesAttended: [],
      distanceMeters: 1,
      correctsLogId: null,
      correctedAt: null,
      immutable: true,
    })
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set({
      firmId: firmB,
      visitId: arrived.visitId,
      advocateId: partner.uid,
      initials: "SS",
      courtKey: "city-courts",
      court: "City Courts",
      kind: "correction",
      source: "geofence",
      disposition: "accepted",
      flagged: false,
      at: Timestamp.fromMillis(nowMs),
      correctsLogId: arrived.logId,
      correctedAt: Timestamp.fromMillis(IN + 2 * 24 * 60 * 60 * 1000),
      casesAttended: [],
      immutable: true,
    })
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set({
      firmId: firmB,
      visitId: uniq("visit"),
      advocateId: "other-advocate",
      initials: "ZZ",
      courtKey: "other-firm-day",
      court: "Other Firm Day",
      kind: "check_in",
      source: "manual",
      disposition: "accepted",
      flagged: true,
      at: Timestamp.fromMillis(IN),
      dayKey: "2026-07-07",
      casesAttended: [],
      immutable: true,
    })
    const day = await send(report, firmA, partner, { date: "2026-07-07" })
    const rendered = JSON.stringify(day)
    expect(rendered).not.toContain("Other Firm")
    expect(rendered).not.toContain("other-firm")
    expect(day.rows.some((row) => row.visits.some((visitRow) => visitRow.durationMins === 3 * 24 * 60))).toBe(true)
    expect(await send(visitReport, firmA, partner, { visitId: arrived.visitId })).toMatchObject({
      visitId: arrived.visitId,
      durationMins: 3 * 24 * 60,
    })
    expect(left.durationMins).toBe(3 * 24 * 60)
  }, 60_000)

  it("M14: a new check-in closes an expired visit with an unknown duration", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Expire", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    await send(upsert, firmId, partner, fenceBody("high-court", { name: "High Court" }))
    nowMs = IN
    const first = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    const hour = await send(checkIn, firmId, partner, point({ courtKey: "high-court" }))
    nowMs = IN + OPEN_VISIT_MAX_MS - 1
    await expect(send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))).rejects.toMatchObject({
      status: 409,
      code: "already_checked_in",
    })
    expect((await adminDb().collection("court_visits").doc(first.visitId).get()).get("outTime") ?? null).toBeNull()
    nowMs = IN + OPEN_VISIT_MAX_MS
    const onTheHour = await send(checkIn, firmId, partner, point({ courtKey: "high-court" }))
    expect(onTheHour.visitId).not.toBe(hour.visitId)
    const exactClose = (await adminDb().collection("court_visits").doc(hour.visitId).get()).data()
    expect(exactClose?.durationMins).toBeNull()
    expect(exactClose?.durationStatus).toBe("auto_closed")
    expect(exactClose?.durationMins).not.toBe(18 * 60)
    nowMs = IN + OPEN_VISIT_MAX_MS + 1_000
    const second = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    expect(second.visitId).not.toBe(first.visitId)
    const closed = (await adminDb().collection("court_visits").doc(first.visitId).get()).data()
    expect(closed?.outTime).toBeTruthy()
    expect(closed?.flagged).toBe(true)
    expect(closed?.durationMins).toBeNull()
    expect(closed?.durationStatus).toBe("auto_closed")
    const day = await send(report, firmId, partner, { date: "2026-07-07" })
    const closedRow = day.rows.flatMap((row) => row.visits).find((visitRow) => visitRow.visitId === first.visitId)
    expect(closedRow).toMatchObject({ durationMins: null, durationStatus: "auto_closed" })
    expect(closedRow?.durationMins).not.toBe(18 * 60)
    const expiry = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs
      .map((doc) => doc.data())
      .find((row) => row.reason === "open_visit_expired" && row.visitId === first.visitId)
    expect(expiry).toMatchObject({ kind: "check_out", disposition: "flagged", visitId: first.visitId })
    expect(expiry).not.toHaveProperty("lat")
    expect(expiry).not.toHaveProperty("consent")
  }, 60_000)

  it("M3b M4 M4b: a missing visit does not lock check-in, and a purge clears the pointer for every linked matter", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Pointer", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const matterA = uniq("matter")
    const matterB = uniq("matter")
    for (const matterId of [matterA, matterB]) {
      await adminDb().collection("matters").doc(matterId).set({ firmId, classification: "internal", title: "Synthetic", stage: "pre_filing", status: "open" })
    }
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    for (const matterId of [matterA, matterB]) {
      await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid })
    }
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmId, partner, point({ courtKey: "city-courts", matterIds: [matterA, matterB] }))
    const pointerId = `${firmId}__${partner.uid}__city-courts`
    await adminDb().collection("court_visits").doc(arrived.visitId).delete()
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).exists).toBe(true)
    const healed = await send(checkIn, firmId, partner, point({ courtKey: "city-courts", matterIds: [matterA] }))
    expect(healed.visitId).not.toBe(arrived.visitId)
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).get("visitId")).toBe(healed.visitId)

    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(adminDb().collection("court_visits").doc(healed.visitId))
      await purgeCourtVisits(tx, [snap])
    })
    expect((await adminDb().collection("court_visits").doc(healed.visitId).get()).exists).toBe(false)
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).exists).toBe(false)
    nowMs = IN + 120_000
    const again = await send(checkIn, firmId, partner, point({ courtKey: "city-courts", matterIds: [matterB] }))
    expect(again.visitId).toEqual(expect.any(String))

    const visitStore = inventory().stores.find((store) => store.name === "court_visits")
    const locationStore = inventory().stores.find((store) => store.name === "court_attendance_locations")
    expect(visitStore && locationStore).toBeTruthy()
    const bySecond = await sagaInternals.matterRows(visitStore!, "purge", firmId, matterB, 10)
    expect(bySecond.map((doc) => doc.id)).toContain(again.visitId)
    const fixes = await sagaInternals.matterRows(locationStore!, "purge", firmId, matterB, 10)
    expect(fixes.length).toBeGreaterThan(0)
    expect(fixes.every((doc) => (doc.get("matterIds") as string[]).includes(matterB))).toBe(true)
  }, 60_000)

  it("M13: a check-out past 18 hours is flagged and one at the boundary is not", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Late", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    await send(upsert, firmId, partner, fenceBody("high-court", { name: "High Court" }))
    nowMs = IN
    await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    await send(checkIn, firmId, partner, point({ courtKey: "high-court" }))
    nowMs = IN + OPEN_VISIT_MAX_MS
    const exact = await send(checkOut, firmId, partner, point({ courtKey: "city-courts" }))
    expect(exact.flagged).toBe(false)
    expect(exact.durationMins).toBe(18 * 60)
    expect((await adminDb().collection("court_visits").doc(exact.visitId).get()).get("flagged")).toBe(false)
    nowMs = IN + OPEN_VISIT_MAX_MS + 1
    const late = await send(checkOut, firmId, partner, point({ courtKey: "high-court" }))
    expect(late.flagged).toBe(true)
    expect(late.durationMins).toBe(18 * 60)
  }, 60_000)

  it("S2 S3 N16 allow-on-refusal: a refused check-out stays open and the audit decision is deny", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Refuse", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    nowMs = OUT
    await expect(send(checkOut, firmId, partner, point({ courtKey: "city-courts", lat: 24.87 }))).rejects.toMatchObject({
      status: 422,
      code: "outside_geofence",
    })
    const visit = (await adminDb().collection("court_visits").doc(arrived.visitId).get()).data()
    expect(visit?.outTime ?? null).toBeNull()
    expect((await adminDb().collection("court_open_visits").doc(`${firmId}__${partner.uid}__city-courts`).get()).exists).toBe(true)
    const refused = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs.filter((doc) => doc.get("kind") === "check_out")
    expect(refused).toHaveLength(1)
    expect(refused[0].data()).toMatchObject({ disposition: "rejected", visitId: null })
    expect(refused[0].data()).not.toHaveProperty("consent")
    expect((await adminDb().collection("court_open_visits").doc(`${firmId}__${partner.uid}__city-courts`).get()).get("visitId")).toBe(arrived.visitId)
    const fixes = await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()
    expect(fixes.docs.filter((doc) => doc.get("logId") === refused[0].id)).toHaveLength(0)
    const audit = await adminDb().collection("audit_log").where("target", "==", `court_attendance_logs/${refused[0].id}`).get()
    expect(audit.docs.map((doc) => doc.get("decision"))).toEqual(["deny"])
  }, 60_000)

  it("M26 N12: a non-member and an under-cleared partner cannot correct a matter log", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Correct", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      classification: "privileged-restricted",
      title: "Sealed",
      stage: "pre_filing",
      status: "open",
    })
    const holder = await mintIdToken(claims(firmId, "partner"))
    const outsider = await mintIdToken(claims(firmId, "partner"))
    const junior = await mintIdToken({ firmId, role: "partner", clearanceLevel: "internal" })
    for (const member of [holder, outsider, junior]) {
      await adminDb().collection("users").doc(member.uid).set({ initials: "SS" }, { merge: true })
    }
    await adminDb().collection("matter_members").doc(`${matterId}_${holder.uid}`).set({ firmId, matterId, userId: holder.uid })
    await adminDb().collection("matter_members").doc(`${matterId}_${junior.uid}`).set({ firmId, matterId, userId: junior.uid })
    await send(upsert, firmId, holder, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmId, holder, point({ courtKey: "city-courts", matterIds: [matterId] }))
    await expect(send(correct, firmId, outsider, { logId: arrived.logId, note: "Not my file" })).rejects.toMatchObject({
      status: 403,
      code: "not_member",
    })
    await expect(send(correct, firmId, junior, { logId: arrived.logId, note: "Under cleared" })).rejects.toMatchObject({
      status: 403,
      code: "clearance",
    })
    const audits = (await adminDb().collection("audit_log").where("firmId", "==", firmId).get()).docs.filter((doc) => doc.get("action") === "court.attendance.correct")
    const reasons = audits.map((doc) => doc.get("reason"))
    expect(reasons).toContain("not_member")
    expect(reasons).not.toContain("not-member")
    const corrections = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs.filter((doc) => doc.get("kind") === "correction")
    expect(corrections).toHaveLength(0)
  }, 60_000)

  it("M17: truncated follows permitted rows, so a caller who sees nothing is not told the page was cut", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Page", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const openId = uniq("matter")
    const sealedId = uniq("matter")
    await adminDb().collection("matters").doc(openId).set({ firmId, classification: "internal", title: "Open", stage: "pre_filing", status: "open" })
    await adminDb().collection("matters").doc(sealedId).set({ firmId, classification: "internal", title: "Hidden", stage: "pre_filing", status: "open" })
    const partner = await mintIdToken(claims(firmId, "partner"))
    const outsider = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await adminDb().collection("users").doc(outsider.uid).set({ initials: "ZZ" }, { merge: true })
    await adminDb().collection("matter_members").doc(`${openId}_${partner.uid}`).set({ firmId, matterId: openId, userId: partner.uid })
    const early = Timestamp.fromMillis(Date.parse("2026-07-07T04:30:00.000Z"))
    const later = Timestamp.fromMillis(Date.parse("2026-07-07T04:31:00.000Z"))
    const row = (matterId: string, court: string, scheduledAt: Timestamp) => ({
      firmId, matterId, court, bench: "SB-I", scheduledAt, dayKey: "2026-07-07",
      briefHolderId: partner.uid, briefHolderInitials: "SS", classification: "internal",
    })
    await adminDb().collection("court_appearances").doc(uniq("app")).set(row(openId, "City Courts", early))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(row(openId, "Second Bench", later))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(row(sealedId, "Sealed Bench", later))
    courtPresenceTestSeam.maxRows = 1
    try {
      const hidden = await send(calendar, firmId, outsider, { from: "2026-07-07", to: "2026-07-07" })
      expect(hidden).toMatchObject({ truncated: false })
      expect(JSON.stringify(hidden)).not.toContain("City Courts")
      expect(JSON.stringify(hidden)).not.toContain("Sealed Bench")
      const page = await send(calendar, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
      expect(page).toMatchObject({ truncated: true })
      expect(JSON.stringify(page)).not.toContain("Sealed Bench")
    } finally {
      courtPresenceTestSeam.maxRows = undefined
    }
  }, 60_000)

  it("R4: check-out of a dangling pointer returns not_checked_in and the next check-in can open", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Dangle", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    const pointerId = `${firmId}__${partner.uid}__city-courts`
    await adminDb().collection("court_visits").doc(arrived.visitId).delete()
    nowMs = OUT
    await expect(send(checkOut, firmId, partner, point({ courtKey: "city-courts" }))).rejects.toMatchObject({
      status: 409,
      code: "not_checked_in",
    })
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).exists).toBe(false)
    const again = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    expect(again.visitId).not.toBe(arrived.visitId)
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).get("visitId")).toBe(again.visitId)
  }, 60_000)

  it("R6: a correction of a log linked to two matters needs membership of both", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Two", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const matterA = uniq("matter")
    const matterB = uniq("matter")
    for (const matterId of [matterA, matterB]) {
      await adminDb().collection("matters").doc(matterId).set({ firmId, classification: "internal", title: "Synthetic", stage: "pre_filing", status: "open" })
    }
    const both = await mintIdToken(claims(firmId, "partner"))
    const one = await mintIdToken(claims(firmId, "partner"))
    for (const member of [both, one]) {
      await adminDb().collection("users").doc(member.uid).set({ initials: "SS" }, { merge: true })
    }
    await adminDb().collection("matter_members").doc(`${matterA}_${both.uid}`).set({ firmId, matterId: matterA, userId: both.uid })
    await adminDb().collection("matter_members").doc(`${matterB}_${both.uid}`).set({ firmId, matterId: matterB, userId: both.uid })
    await adminDb().collection("matter_members").doc(`${matterA}_${one.uid}`).set({ firmId, matterId: matterA, userId: one.uid })
    await send(upsert, firmId, both, fenceBody("city-courts"))
    nowMs = IN
    const arrived = await send(checkIn, firmId, both, point({ courtKey: "city-courts", matterIds: [matterA, matterB] }))
    await expect(send(correct, firmId, one, { logId: arrived.logId, note: "Only the first file" })).rejects.toMatchObject({
      status: 403,
      code: "not_member",
    })
    const before = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs.filter((doc) => doc.get("kind") === "correction")
    expect(before).toHaveLength(0)
    const saved = await send(correct, firmId, both, { logId: arrived.logId, note: "Both files" })
    expect(saved.correctsLogId).toBe(arrived.logId)
    const audits = (await adminDb().collection("audit_log").where("firmId", "==", firmId).where("action", "==", "court.attendance.correct").get()).docs
    expect(audits.map((doc) => doc.get("reason"))).toContain("not_member")
    expect(audits.map((doc) => doc.get("reason"))).not.toContain("not-member")
  }, 60_000)

  it("R7: a second matter is found on the array, and a third matter is not", async () => {
    const firmId = uniq("firm")
    const matterA = uniq("matter")
    const matterB = uniq("matter")
    const matterC = uniq("matter")
    const visitId = uniq("visit")
    const onlyA = uniq("visit")
    const locationId = uniq("loc")
    await adminDb().collection("court_visits").doc(visitId).set({
      firmId, matterId: matterA, casesAttended: [matterA, matterB], advocateId: "adv", courtKey: "city-courts",
    })
    await adminDb().collection("court_visits").doc(onlyA).set({
      firmId, matterId: matterA, casesAttended: [matterA], advocateId: "adv", courtKey: "other-court",
    })
    await adminDb().collection("court_attendance_locations").doc(locationId).set({
      firmId, matterId: matterA, matterIds: [matterA, matterB],
    })
    const visitStore = inventory().stores.find((store) => store.name === "court_visits")
    const locationStore = inventory().stores.find((store) => store.name === "court_attendance_locations")
    expect(visitStore && locationStore).toBeTruthy()
    const bySecond = await sagaInternals.matterRows(visitStore!, "purge", firmId, matterB, 10)
    expect(bySecond.map((doc) => doc.id)).toEqual([visitId])
    const byThird = await sagaInternals.matterRows(visitStore!, "purge", firmId, matterC, 10)
    expect(byThird).toHaveLength(0)
    const fixes = await sagaInternals.matterRows(locationStore!, "purge", firmId, matterB, 10)
    expect(fixes.map((doc) => doc.id)).toEqual([locationId])
    const otherFixes = await sagaInternals.matterRows(locationStore!, "purge", firmId, matterC, 10)
    expect(otherFixes).toHaveLength(0)
  }, 60_000)

  it("R2b M4 M4b: the purge job deletes the pointer only when it names the purged visit", async () => {
    const firmId = uniq("firm")
    const matterA = uniq("matter")
    const advocateId = uniq("adv")
    const visitId = uniq("visit")
    const otherVisit = uniq("visit")
    const pointerId = `${firmId}__${advocateId}__city-courts`
    const decoyId = `${firmId}__${advocateId}__high-court`
    await adminDb().collection("court_visits").doc(visitId).set({
      firmId, matterId: matterA, casesAttended: [matterA], advocateId, courtKey: "city-courts",
    })
    await adminDb().collection("court_visits").doc(otherVisit).set({
      firmId, matterId: matterA, casesAttended: [matterA], advocateId, courtKey: "high-court",
    })
    await adminDb().collection("court_open_visits").doc(pointerId).set({ firmId, advocateId, courtKey: "city-courts", visitId })
    await adminDb().collection("court_open_visits").doc(decoyId).set({ firmId, advocateId, courtKey: "high-court", visitId: "someone-else" })
    const requestId = uniq("req")
    const key = storeKey("firestore:court_visits")
    await adminDb().collection("deletion_requests").doc(requestId).set({
      firmId,
      matterId: matterA,
      status: "in_progress",
      approvedAt: Timestamp.now(),
      plan: { [key]: "purge" },
      classification: "internal",
    })
    const { jobId } = await adminDb().runTransaction((tx) =>
      enqueueJob(
        tx,
        {
          firmId,
          jobType: "retention.store.purge",
          classification: "internal",
          matterId: null,
          payload: { requestId, storeKeys: [key], part: "g0" },
          idempotencyKey: uniq("purge"),
          createdBy: "system",
        },
        { now: Date.now() }
      )
    )
    expect(await runJobTask({ jobId, seq: 0 }, testDeps(new FakeClock(Date.now())))).toBe("done")
    expect((await adminDb().collection("court_visits").doc(visitId).get()).exists).toBe(false)
    expect((await adminDb().collection("court_open_visits").doc(pointerId).get()).exists).toBe(false)
    expect((await adminDb().collection("court_visits").doc(otherVisit).get()).exists).toBe(false)
    expect((await adminDb().collection("court_open_visits").doc(decoyId).get()).exists).toBe(true)
    expect((await adminDb().collection("court_open_visits").doc(decoyId).get()).get("visitId")).toBe("someone-else")
  }, 60_000)

  it("every court route sends Cache-Control no-store", async () => {
    const routes = ROUTES.filter((route) => route.path.startsWith("/api/d6/court-presence"))
    expect(routes).toHaveLength(12)
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Cache", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    const router = createRouter(ROUTES)
    for (const route of routes) {
      const { res, out } = mockRes()
      const isGet = route.method === "GET"
      const headers: Record<string, string> = {
        authorization: `Bearer ${partner.token}`,
        "x-firm-id": firmId,
        "x-forwarded-for": "203.0.113.44",
        ...(isGet ? {} : { "content-type": "application/json", "idempotency-key": uniq("idem") }),
      }
      await router(
        {
          method: route.method,
          path: route.path,
          headers,
          body: isGet ? {} : {},
          rawBody: Buffer.from("{}"),
          query: isGet ? { from: "2026-07-07", to: "2026-07-07" } : undefined,
          ip: "127.0.0.1",
        } as never,
        res as never
      )
      expect(out.headers["cache-control"], route.path).toBe("no-store")
    }
    const listed = await send(calendar, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
    expect(listed).toMatchObject({ truncated: false })
  }, 60_000)

  it("LOW-5: a partner cannot name a non-member associate as brief holder on a restricted matter", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Brief", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      classification: "privileged-restricted",
      title: "Restricted file",
      stage: "pre_filing",
      status: "open",
    })
    const partner = await mintIdToken(claims(firmId, "partner"))
    const associate = await mintIdToken(claims(firmId, "associate"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await adminDb().collection("users").doc(associate.uid).set({ initials: "AK" }, { merge: true })
    await adminDb().collection("matter_members").doc(`${matterId}_${partner.uid}`).set({ firmId, matterId, userId: partner.uid })
    const when = "2026-07-07T04:30:00.000Z"
    await expect(
      send(assign, firmId, partner, { matterId, court: "City Courts", bench: "SB-I", scheduledAt: when, briefHolderId: associate.uid })
    ).rejects.toMatchObject({ status: 403, code: "not_member" })
    expect((await adminDb().collection("court_appearances").where("firmId", "==", firmId).get()).size).toBe(0)
    const own = await send(assign, firmId, partner, { matterId, court: "City Courts", bench: "SB-I", scheduledAt: when })
    expect(own.briefHolderId).toBe(partner.uid)
    await expect(send(brief, firmId, partner, { appearanceId: own.appearanceId, briefHolderId: associate.uid })).rejects.toMatchObject({
      status: 403,
      code: "not_member",
    })
    expect((await adminDb().collection("court_appearances").doc(own.appearanceId).get()).get("briefHolderId")).toBe(partner.uid)
    await adminDb().collection("matter_members").doc(`${matterId}_${associate.uid}`).set({ firmId, matterId, userId: associate.uid })
    const named = await send(brief, firmId, partner, { appearanceId: own.appearanceId, briefHolderId: associate.uid })
    expect(named.briefHolderId).toBe(associate.uid)
  }, 60_000)

  it("N1: a non-member does not see a restricted matter", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Allow", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const sealedId = uniq("matter")
    await adminDb().collection("matters").doc(sealedId).set({
      firmId,
      classification: "privileged-restricted",
      title: "Sealed",
      stage: "pre_filing",
      status: "open",
    })
    const partner = await mintIdToken(claims(firmId, "partner"))
    const associate = await mintIdToken(claims(firmId, "associate"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await adminDb().collection("users").doc(associate.uid).set({ initials: "AK" }, { merge: true })
    await adminDb().collection("matter_members").doc(`${sealedId}_${partner.uid}`).set({ firmId, matterId: sealedId, userId: partner.uid })
    const when = "2026-07-07T04:30:00.000Z"
    await send(assign, firmId, partner, {
      matterId: sealedId,
      court: "Sealed Court N1",
      bench: "Sealed Bench N1",
      scheduledAt: when,
    })
    const hidden = await send(calendar, firmId, associate, { from: "2026-07-07", to: "2026-07-07" })
    expect(JSON.stringify(hidden)).not.toContain("Sealed Court N1")
    expect(hidden).toMatchObject({ truncated: false })
    const seen = await send(calendar, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
    expect(JSON.stringify(seen)).toContain("Sealed Court N1")
  }, 60_000)

  it("LOW-13: a hidden first page does not drop later visible rows or report truncated false", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Page", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const openId = uniq("matter")
    const sealedId = uniq("matter")
    await adminDb().collection("matters").doc(openId).set({ firmId, classification: "internal", title: "Open", stage: "pre_filing", status: "open" })
    await adminDb().collection("matters").doc(sealedId).set({
      firmId,
      classification: "privileged-restricted",
      title: "Sealed",
      stage: "pre_filing",
      status: "open",
    })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await adminDb().collection("matter_members").doc(`${openId}_${partner.uid}`).set({ firmId, matterId: openId, userId: partner.uid })
    const at = (minute: number) => Timestamp.fromMillis(Date.parse("2026-07-07T04:00:00.000Z") + minute * 60_000)
    const appearance = (matterId: string, court: string, minute: number) => ({
      firmId,
      matterId,
      court,
      bench: "SB-I",
      scheduledAt: at(minute),
      dayKey: "2026-07-07",
      briefHolderId: partner.uid,
      briefHolderInitials: "SS",
      classification: "internal",
    })
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(sealedId, "Hidden One", 1))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(sealedId, "Hidden Two", 2))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(sealedId, "Hidden Three", 3))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(openId, "Visible One", 4))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(openId, "Visible Two", 5))
    await adminDb().collection("court_appearances").doc(uniq("app")).set(appearance(openId, "Visible Three", 6))
    const log = (matterId: string, court: string, minute: number) => ({
      firmId,
      matterId,
      casesAttended: [matterId],
      court,
      courtKey: court.toLowerCase().replace(/ /g, "-"),
      bench: "SB-I",
      advocateId: partner.uid,
      initials: "SS",
      visitId: uniq("visit"),
      kind: "check_in",
      source: "manual",
      disposition: "accepted",
      flagged: false,
      at: at(minute),
      dayKey: "2026-07-07",
      classification: "internal",
      actorId: partner.uid,
    })
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(sealedId, "Hidden Yard", 1))
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(sealedId, "Hidden Yard Two", 2))
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(sealedId, "Hidden Yard Three", 3))
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(openId, "Visible Yard", 4))
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(openId, "Visible Yard Two", 5))
    await adminDb().collection("court_attendance_logs").doc(uniq("log")).set(log(openId, "Visible Yard Three", 6))
    courtPresenceTestSeam.maxRows = 2
    try {
      const days = await send(calendar, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
      const stats = await send(coverage, firmId, partner, { from: "2026-07-07", to: "2026-07-07" })
      const day = await send(report, firmId, partner, { date: "2026-07-07" })
      const calendarText = JSON.stringify(days)
      const coverageText = JSON.stringify(stats)
      const reportText = JSON.stringify(day)
      for (const [body, text] of [[days, calendarText], [stats, coverageText], [day, reportText]] as const) {
        expect(body).toMatchObject({ truncated: true })
        expect(text).not.toContain("Hidden")
      }
      expect(calendarText).toContain("Visible One")
      expect(calendarText).toContain("Visible Two")
      expect(calendarText).not.toContain("Visible Three")
      expect(coverageText).toContain("Visible One")
      expect(coverageText).toContain("Visible Two")
      expect(coverageText).not.toContain("Visible Three")
      expect(reportText.split("Visible Yard").length - 1).toBe(2)
      expect(reportText).not.toContain("Visible Yard Three")
    } finally {
      courtPresenceTestSeam.maxRows = undefined
    }
  }, 60_000)
})
