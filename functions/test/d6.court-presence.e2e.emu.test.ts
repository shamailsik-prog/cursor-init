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
type CheckIn = { visitId: string; logId: string; disposition: string; flagged: boolean; advocateId?: string; source?: string }
type CheckOut = { visitId: string; logId: string; durationMins: number; flagged?: boolean; source?: string }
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
    const rejected = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs.map((doc) => doc.data())
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toMatchObject({ disposition: "rejected", visitId: null, immutable: true, reason: "outside_geofence", accuracyMeters: 10 })
    expect(typeof rejected[0].distanceMeters).toBe("number")
    expect(rejected[0]).not.toHaveProperty("lat")
    expect(rejected[0]).not.toHaveProperty("lng")
    expect(rejected[0]).not.toHaveProperty("consent")
    expect((await adminDb().collection("court_attendance_locations").where("firmId", "==", firmId).get()).size).toBe(0)
    expect((await adminDb().collection("court_visits").where("firmId", "==", firmId).get()).size).toBe(0)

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

  it("lets a new check-in proceed after an open visit expires", async () => {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "Expire", mfaEnforcedRoles: [], rateLimits: { general: 5000 } })
    const partner = await mintIdToken(claims(firmId, "partner"))
    await adminDb().collection("users").doc(partner.uid).set({ initials: "SS" }, { merge: true })
    await send(upsert, firmId, partner, fenceBody("city-courts"))
    nowMs = IN
    const first = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    nowMs = IN + 18 * 60 * 60 * 1000 + 1_000
    const second = await send(checkIn, firmId, partner, point({ courtKey: "city-courts" }))
    expect(second.visitId).not.toBe(first.visitId)
    const closed = (await adminDb().collection("court_visits").doc(first.visitId).get()).data()
    expect(closed?.outTime).toBeTruthy()
    expect(closed?.flagged).toBe(true)
    const expiry = (await adminDb().collection("court_attendance_logs").where("firmId", "==", firmId).get()).docs
      .map((doc) => doc.data())
      .find((row) => row.reason === "open_visit_expired")
    expect(expiry).toMatchObject({ kind: "check_out", disposition: "flagged", visitId: first.visitId })
    expect(expiry).not.toHaveProperty("lat")
    expect(expiry).not.toHaveProperty("consent")
  }, 60_000)
})
