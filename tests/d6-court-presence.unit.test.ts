import { readFileSync } from "node:fs"
import { COURT_LOCATION_RETENTION_DAYS } from "@/lib/court-presence/retention"
import { describe, expect, it } from "vitest"
import { evaluateFence, haversineMeters } from "@/lib/court-presence/geo"
import { COURT_PRESENCE_TRANSPORT } from "@/lib/court-presence/collections"
import {
  calendarOf,
  coverageOf,
  visitsFromLogs,
  type AppearanceFact,
  type AttendanceFact,
} from "@/lib/court-presence/report"
import { daySpan, durationMins, pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import { decide, type DecisionCaller, type DecisionMatter } from "@/platform/p5/permissionDecision"

const IN = Date.parse("2026-07-07T04:42:00.000Z")
const OUT = Date.parse("2026-07-07T08:15:00.000Z")

function fact(partial: Partial<AttendanceFact> & Pick<AttendanceFact, "logId" | "kind" | "atMs">): AttendanceFact {
  return {
    advocateId: "adv",
    initials: "SS",
    courtKey: "city-courts",
    court: "City Courts",
    source: "geofence",
    disposition: "accepted",
    visitId: "v1",
    casesAttended: [],
    flagged: false,
    correctsLogId: null,
    correctedAtMs: null,
    ...partial,
  }
}

function hearing(partial: Partial<AppearanceFact> & Pick<AppearanceFact, "appearanceId">): AppearanceFact {
  return {
    matterId: "m1",
    court: "City Courts",
    bench: "SB-I",
    dayKey: "2026-07-07",
    scheduledAt: "2026-07-07T04:30:00.000Z",
    briefHolderId: "holder",
    briefHolderInitials: "SS",
    appearedById: null,
    appearedByInitials: null,
    outcome: null,
    ...partial,
  }
}

const partner: DecisionCaller = { role: "partner", firmId: "f", clearanceLevel: "internal" }
const matter: DecisionMatter = { firmId: "f", classification: "internal" }

describe("court presence geometry and diary", () => {
  it("measures a short northward step and refuses a coarse fix before trusting distance", () => {
    const metres = haversineMeters({ lat: 24.86, lng: 67 }, { lat: 24.861, lng: 67 })
    expect(metres).toBeGreaterThan(110)
    expect(metres).toBeLessThan(112)
    expect(haversineMeters({ lat: 24.86, lng: 67 }, { lat: 24.86, lng: 67 })).toBe(0)
    const fence = {
      lat: 24.87,
      lng: 67.011,
      accuracyMeters: 10,
      centerLat: 24.856,
      centerLng: 67.011,
      radiusMeters: 200,
      accuracyMaxMeters: 50,
      outOfFence: "reject" as const,
    }
    expect(evaluateFence(fence).ok).toBe(false)
    expect(evaluateFence(fence)).toMatchObject({ code: "outside_geofence" })
    expect(evaluateFence({ ...fence, accuracyMeters: 80 })).toMatchObject({ ok: false, code: "location_inaccurate", distanceMeters: null })
    expect(evaluateFence({ ...fence, outOfFence: "flag" })).toMatchObject({ ok: true, disposition: "flagged", flagged: true })
    expect(evaluateFence({ ...fence, lat: 24.856, lng: 67.011 })).toMatchObject({ ok: true, disposition: "accepted", flagged: false })
    expect(evaluateFence({ ...fence, lat: 91 })).toMatchObject({ code: "invalid_location" })
    expect(evaluateFence({ ...fence, lat: 24.856, lng: 67.011, accuracyMeters: 0 })).toMatchObject({ ok: false, code: "invalid_location" })
  })

  it("accepts a fix sitting on the accuracy threshold and on the fence radius", () => {
    const center = { lat: 24.856, lng: 67.011 }
    const point = { lat: center.lat + 0.001, lng: center.lng }
    const distance = haversineMeters(center, point)
    const onTheLine = evaluateFence({
      lat: point.lat,
      lng: point.lng,
      accuracyMeters: 50,
      centerLat: center.lat,
      centerLng: center.lng,
      radiusMeters: distance,
      accuracyMaxMeters: 50,
      outOfFence: "reject",
    })
    expect(distance).toBeGreaterThan(0)
    expect(onTheLine).toMatchObject({ ok: true, disposition: "accepted", flagged: false })
    expect(
      evaluateFence({
        lat: center.lat,
        lng: center.lng,
        accuracyMeters: 50,
        centerLat: center.lat,
        centerLng: center.lng,
        radiusMeters: 200,
        accuracyMaxMeters: 50,
        outOfFence: "reject",
      }).ok
    ).toBe(true)
  })

  it("keeps the Pakistan civil day and floors duration", () => {
    expect(pktDayKey(IN)).toBe("2026-07-07")
    expect(pktDayKey(Date.parse("2026-07-06T18:30:00.000Z"))).toBe("2026-07-06")
    expect(pktDayKey(Date.parse("2026-07-06T19:30:00.000Z"))).toBe("2026-07-07")
    expect(pktDayStartMs("2026-07-07")).toBe(Date.parse("2026-07-06T19:00:00.000Z"))
    expect(durationMins(IN, OUT)).toBe(213)
    expect(durationMins(OUT, IN)).toBe(0)
    expect(daySpan("2026-07-07", "2026-07-08")).toBe(1)
  })

  it("pairs visits, applies a correction as a new fact, and omits a rejected attempt", () => {
    const checkIn = fact({ logId: "in", kind: "check_in", atMs: IN })
    const rejected = fact({ logId: "bad", kind: "check_in", atMs: IN + 1, disposition: "rejected", visitId: null })
    const checkOut = fact({ logId: "out", kind: "check_out", atMs: OUT })
    const correction = fact({
      logId: "fix",
      kind: "correction",
      atMs: OUT + 60_000,
      correctsLogId: "in",
      correctedAtMs: IN + 5 * 60_000,
      visitId: "v1",
    })
    const visits = visitsFromLogs([checkOut, rejected, correction, checkIn])
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ durationMins: 208, corrected: true, inMs: IN + 5 * 60_000 })
    expect(checkIn.atMs).toBe(IN)
    expect("lat" in checkIn).toBe(false)
  })

  it("keeps a corrected checkout on its own visit when the new time passes the next check-in", () => {
    const visits = visitsFromLogs([
      fact({ logId: "a-in", kind: "check_in", atMs: 10 * 60_000, visitId: "A" }),
      fact({ logId: "a-out", kind: "check_out", atMs: 20 * 60_000, visitId: "A" }),
      fact({ logId: "b-in", kind: "check_in", atMs: 30 * 60_000, visitId: "B" }),
      fact({ logId: "b-out", kind: "check_out", atMs: 40 * 60_000, visitId: "B" }),
      fact({
        logId: "fix",
        kind: "correction",
        atMs: 8 * 24 * 60 * 60_000,
        visitId: "A",
        correctsLogId: "a-out",
        correctedAtMs: 35 * 60_000,
      }),
    ])
    expect(visits.find((row) => row.visitId === "A")).toMatchObject({ inMs: 10 * 60_000, outMs: 35 * 60_000 })
    expect(visits.find((row) => row.visitId === "B")).toMatchObject({ inMs: 30 * 60_000, outMs: 40 * 60_000 })
  })

  it("pairs a same-millisecond check-in before a check-out whose id sorts first", () => {
    const visits = visitsFromLogs([
      fact({ logId: "m-out", kind: "check_out", atMs: 1_000, visitId: null, source: "manual" }),
      fact({ logId: "z-in", kind: "check_in", atMs: 1_000, visitId: null }),
    ])
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ outMs: 1_000, checkOutSource: "manual" })
  })

  it("an auto-closed visit records no measured duration", () => {
    const visits = visitsFromLogs([
      fact({ logId: "in", kind: "check_in", atMs: 1_000 }),
      fact({
        logId: "out",
        kind: "check_out",
        atMs: 1_000 + 18 * 60 * 60 * 1000,
        source: "manual",
        flagged: true,
        unknownDuration: true,
      }),
    ])
    expect(visits[0]).toMatchObject({ durationMins: null, durationStatus: "auto_closed", flagged: true })
  })

  it("counts brief-holder coverage separately from who appeared", () => {
    const rows = [
      hearing({ appearanceId: "a", appearedById: null }),
      hearing({ appearanceId: "b", appearedById: "holder", appearedByInitials: "SS", outcome: "Adjourned" }),
      hearing({ appearanceId: "c", court: "SHC", appearedById: "other", appearedByInitials: "AK", briefHolderId: "holder" }),
    ]
    const coverage = coverageOf(rows)
    expect(coverage.hearings).toBe(3)
    expect(coverage.uncovered).toBe(1)
    expect(coverage.byLawyer.find((row) => row.advocateId === "holder")).toMatchObject({
      asBriefHolder: 3,
      appeared: 1,
      briefHeldByOther: 1,
    })
    expect(coverage.byCourt.find((row) => row.court === "City Courts")).toMatchObject({ uncovered: 1, withOutcome: 1 })
    expect(calendarOf(rows)).toEqual([{ date: "2026-07-07", items: rows }])
  })
})

describe("court presence permissions", () => {
  it("keeps clients and accounts off the diary and requires a matter to assign an appearance", () => {
    expect(decide(partner, "court.appearance.write", matter, true)).toMatchObject({ allow: true })
    expect(decide(partner, "court.appearance.write", undefined, true).reason).toBe("cross-firm")
    expect(decide({ ...partner, role: "intern" }, "court.appearance.write", matter, true).reason).toBe("role-not-permitted")
    expect(decide({ ...partner, role: "client" }, "court.attendance.write", undefined, false).reason).toBe("client-denied")
    expect(decide({ ...partner, role: "accounts" }, "court.geofence.read", undefined, false).reason).toBe("accounts-register-only")
    expect(decide({ ...partner, role: "associate" }, "court.geofence.manage", undefined, false).reason).toBe("role-not-permitted")
    expect(decide(partner, "court.attendance.correct", undefined, false)).toMatchObject({ allow: true })
    expect(decide(partner, "court.attendance.correct", matter, false).reason).toBe("not-member")
    expect(
      decide(partner, "court.attendance.correct", { firmId: "f", classification: "privileged-restricted" }, true).reason
    ).toBe("clearance")
    expect(decide(partner, "court.not-a-real-action", matter, true).reason).toBe("unknown-action")
    expect(decide({ ...partner, role: "associate" }, "court.attendance.write", { firmId: "other", classification: "internal" }, true).reason).toBe("cross-firm")
  })
})

describe("court presence source bounds", () => {
  it("does not send SMS or transmit to a court, and attendance logs are created only", () => {
    const source = readFileSync("functions/src/d6/courtPresence/ops.ts", "utf8")
    expect(source.toLowerCase()).not.toMatch(/twilio|whatsapp|sendgrid|\bsms\b/)
    expect(source).not.toMatch(/COURT_ATTENDANCE_LOGS_COLLECTION\)[\s\S]{0,80}\.(update|delete|set)\(/)
    expect(source).toContain("tx.create")
    expect(COURT_PRESENCE_TRANSPORT).toBe("none")
  })

  it("keeps location fixes on their own expiring class and deletes appearances with the matter", () => {
    const policy = JSON.parse(readFileSync("infra/retention/policy.json", "utf8")) as {
      classes: Record<string, { periodDays: number | null; basis: string; onMatterDeletion: string; periodicAction: string }>
    }
    const inventory = JSON.parse(readFileSync("infra/retention/inventory.json", "utf8")) as {
      profiles: Record<string, { classification: string; retentionClass: string }>
      stores: Array<{ name: string; profile: string; key: { kind: string; field?: string }; ageField?: { field: string } }>
    }
    expect(COURT_LOCATION_RETENTION_DAYS).toBe(90)
    expect(policy.classes.court_location_fix.periodDays).toBe(COURT_LOCATION_RETENTION_DAYS)
    expect(policy.classes.court_location_fix.periodicAction).toBe("purge")
    expect(policy.classes.court_location_fix.basis).toContain("[REQUIRES VERIFICATION]")
    expect(inventory.profiles.court_location_fix.classification).toContain("[REQUIRES VERIFICATION]")
    expect(inventory.profiles.court_location_fix.classification).toContain(String(COURT_LOCATION_RETENTION_DAYS))
    expect(policy.classes.court_presence_record.onMatterDeletion).toBe("purge")
    const store = (name: string) => inventory.stores.find((row) => row.name === name)
    expect(store("court_appearances")).toMatchObject({ profile: "court_presence_record", key: { kind: "field", field: "matterId" } })
    expect(store("court_visits")).toMatchObject({
      profile: "court_presence_record",
      key: { kind: "field", field: "matterId", alsoContains: ["casesAttended"] },
    })
    expect(store("court_attendance_locations")).toMatchObject({
      profile: "court_location_fix",
      key: { kind: "field", field: "matterId", alsoContains: ["matterIds"] },
      ageField: { field: "recordedAt" },
    })
    expect(store("court_attendance_logs")?.profile).toBe("audit_trail")
  })
})
