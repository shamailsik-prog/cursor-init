"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const BASE = "/api/d6/court-presence"

type Point = { lat: number; lng: number; accuracyMeters: number }

function readCode(body: unknown): string | null {
  if (!body || typeof body !== "object") return null
  const error = (body as { error?: { code?: unknown } }).error
  return error && typeof error.code === "string" ? error.code : null
}

function visitRows(body: string): Array<{ courtKey: string; inTime: string | null; outTime: string | null; checkOutSource: string | null }> {
  try {
    const parsed = JSON.parse(body) as { rows?: Array<{ visits?: Array<Record<string, unknown>> }> }
    return (parsed.rows ?? []).flatMap((row) =>
      (row.visits ?? []).map((visit) => ({
        courtKey: typeof visit.courtKey === "string" ? visit.courtKey : "",
        inTime: typeof visit.inTime === "string" ? visit.inTime : null,
        outTime: typeof visit.outTime === "string" ? visit.outTime : null,
        checkOutSource: typeof visit.checkOutSource === "string" ? visit.checkOutSource : null,
      }))
    )
  } catch {
    return []
  }
}

function idOf(body: unknown, key: string): string | null {
  if (!body || typeof body !== "object") return null
  const value = (body as Record<string, unknown>)[key]
  return typeof value === "string" && value !== "" ? value : null
}

function readPosition(accuracyMaxMeters: number): Promise<Point> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("unavailable"))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const accuracyMeters = pos.coords.accuracy
        if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0 || accuracyMeters > accuracyMaxMeters) {
          reject(new Error("coarse"))
          return
        }
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracyMeters })
      },
      () => reject(new Error("unavailable")),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    )
  })
}

export default function CourtPresencePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [courtKey, setCourtKey] = useState("city-courts")
  const [courtName, setCourtName] = useState("City Courts")
  const [lat, setLat] = useState("24.856")
  const [lng, setLng] = useState("67.011")
  const [radius, setRadius] = useState("200")
  const [accuracyMax, setAccuracyMax] = useState("50")
  const [matterId, setMatterId] = useState("")
  const [bench, setBench] = useState("SB-I")
  const [when, setWhen] = useState("2026-07-07T09:30")
  const [appearanceId, setAppearanceId] = useState("")
  const [outcome, setOutcome] = useState("")
  const [consent, setConsent] = useState(false)
  const [date, setDate] = useState("2026-07-07")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [step, setStep] = useState("")
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<string>("")
  const [duration, setDuration] = useState<number | null>(null)

  async function run(name: string, work: () => Promise<LawyerCall>) {
    setBusy(true)
    setStep(name)
    setCall(null)
    const result = await work()
    setCall(result)
    setBusy(false)
    return result
  }

  async function onGeofence(event: FormEvent) {
    event.preventDefault()
    await run("upsertCourtGeofence", () =>
      postFunction(auth, `${BASE}/upsertCourtGeofence`, {
        courtKey,
        name: courtName,
        lat: Number(lat),
        lng: Number(lng),
        radiusMeters: Number(radius),
        accuracyMaxMeters: Number(accuracyMax),
        outOfFence: "reject",
        active: true,
      })
    )
  }

  async function onAssign(event: FormEvent) {
    event.preventDefault()
    const result = await run("assignAppearance", () =>
      postFunction(auth, `${BASE}/assignAppearance`, {
        matterId,
        court: courtName,
        courtKey,
        bench,
        scheduledAt: new Date(`${when}:00+05:00`).toISOString(),
      })
    )
    const id = idOf(result.body, "appearanceId")
    if (id) setAppearanceId(id)
  }

  async function onOutcome(event: FormEvent) {
    event.preventDefault()
    await run("recordHearingOutcome", () =>
      postFunction(auth, `${BASE}/recordHearingOutcome`, {
        appearanceId,
        outcome,
      })
    )
  }

  async function move(kind: "checkIn" | "checkOut", manual: boolean) {
    let point: Point | null = null
    if (!manual) {
      try {
        point = await readPosition(Number(accuracyMax) || 50)
      } catch (err) {
        const coarse = err instanceof Error && err.message === "coarse"
        setCall({ ok: false, status: 422, body: { error: { code: coarse ? "location_inaccurate" : "gps_unavailable" } } })
        setStep(kind)
        return
      }
    }
    const matterIds = matterId.trim() ? [matterId.trim()] : []
    const body: Record<string, unknown> = {
      courtKey,
      locationConsent: true,
      matterIds,
      source: manual ? "manual" : "geofence",
    }
    if (manual) body.gpsUnavailable = true
    if (point) {
      body.lat = point.lat
      body.lng = point.lng
      body.accuracyMeters = point.accuracyMeters
    }
    const result = await run(kind, () => postFunction(auth, `${BASE}/${kind}`, body))
    if (kind === "checkOut" && result.ok && result.body && typeof result.body === "object") {
      const mins = (result.body as { durationMins?: unknown }).durationMins
      if (typeof mins === "number") setDuration(mins)
    }
  }

  async function loadReport() {
    const result = await run("getAttendanceReport", () => getFunction(auth, `${BASE}/getAttendanceReport`, { date }))
    setReport(JSON.stringify(result.body))
  }

  async function loadCalendar() {
    await run("listAppearances", () => getFunction(auth, `${BASE}/listAppearances`, { from: date, to: date }))
  }

  async function loadCoverage() {
    await run("getCoverageStats", () => getFunction(auth, `${BASE}/getCoverageStats`, { from: date, to: date }))
  }

  const identifier = call ? idOf(call.body, "appearanceId") ?? idOf(call.body, "visitId") ?? idOf(call.body, "geofenceId") ?? idOf(call.body, "logId") : null

  return (
    <main className="flex flex-col gap-6" data-testid="court-presence-page">
      <h1 className="font-heading text-2xl">Court presence</h1>
      <p className="text-sm">
        Location is recorded only when you check in or check out, and only with this consent. This screen does not send
        SMS and does not transmit anything to a court.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}

      <form className="flex flex-col gap-3" onSubmit={(event) => void onGeofence(event)}>
        <h2 className="text-lg">Court geofence</h2>
        <label className="flex flex-col gap-1 text-sm">
          Court key
          <Input data-testid="court-key" value={courtKey} onChange={(event) => setCourtKey(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Court name
          <Input data-testid="court-name" value={courtName} onChange={(event) => setCourtName(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Latitude
          <Input data-testid="fence-lat" value={lat} onChange={(event) => setLat(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Longitude
          <Input data-testid="fence-lng" value={lng} onChange={(event) => setLng(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Radius metres
          <Input data-testid="fence-radius" value={radius} onChange={(event) => setRadius(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Accuracy threshold metres
          <Input data-testid="fence-accuracy" value={accuracyMax} onChange={(event) => setAccuracyMax(event.target.value)} required />
        </label>
        <Button type="submit" data-testid="save-geofence" disabled={!signedIn || busy}>
          Save geofence
        </Button>
      </form>

      <form className="flex flex-col gap-3" onSubmit={(event) => void onAssign(event)}>
        <h2 className="text-lg">Appearance</h2>
        <label className="flex flex-col gap-1 text-sm">
          Matter
          <Input data-testid="matter-id" value={matterId} onChange={(event) => setMatterId(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Bench
          <Input data-testid="bench" value={bench} onChange={(event) => setBench(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Hearing time
          <Input data-testid="hearing-time" type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} required />
        </label>
        <Button type="submit" data-testid="assign-appearance" disabled={!signedIn || busy}>
          Assign appearance
        </Button>
      </form>

      <form className="flex flex-col gap-3" onSubmit={(event) => void onOutcome(event)}>
        <h2 className="text-lg">Outcome</h2>
        <label className="flex flex-col gap-1 text-sm">
          Appearance
          <Input data-testid="appearance-id" value={appearanceId} onChange={(event) => setAppearanceId(event.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          What happened
          <Input data-testid="outcome-text" value={outcome} onChange={(event) => setOutcome(event.target.value)} required />
        </label>
        <Button type="submit" data-testid="record-outcome" disabled={!signedIn || busy}>
          Record outcome
        </Button>
      </form>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg">Check in and check out</h2>
        <label className="flex items-center gap-2 text-sm">
          <input data-testid="location-consent" type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          I consent to a location fix at check-in and check-out only.
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" data-testid="check-in" disabled={!signedIn || busy || !consent} onClick={() => void move("checkIn", false)}>
            Check in
          </Button>
          <Button type="button" data-testid="check-out" disabled={!signedIn || busy || !consent} onClick={() => void move("checkOut", false)}>
            Check out
          </Button>
          <Button type="button" data-testid="manual-check-in" disabled={!signedIn || busy || !consent} onClick={() => void move("checkIn", true)}>
            Manual check in
          </Button>
          <Button type="button" data-testid="manual-check-out" disabled={!signedIn || busy || !consent} onClick={() => void move("checkOut", true)}>
            Manual check out
          </Button>
        </div>
        {duration !== null ? <p data-testid="last-duration">{duration} minutes</p> : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg">Diary</h2>
        <label className="flex flex-col gap-1 text-sm">
          Pakistan date
          <Input data-testid="report-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} required />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" data-testid="load-calendar" disabled={!signedIn || busy} onClick={() => void loadCalendar()}>
            Calendar
          </Button>
          <Button type="button" data-testid="load-coverage" disabled={!signedIn || busy} onClick={() => void loadCoverage()}>
            Coverage
          </Button>
          <Button type="button" data-testid="load-report" disabled={!signedIn || busy} onClick={() => void loadReport()}>
            Daily attendance
          </Button>
        </div>
        {report ? (
          <>
            <ul className="flex flex-col gap-1 text-sm">
              {visitRows(report).map((row) => (
                <li key={`${row.courtKey}-${row.inTime ?? ""}`} data-testid="visit-row">
                  {row.courtKey}
                  {row.outTime ? ` checked out (${row.checkOutSource ?? "unknown"})` : " open"}
                </li>
              ))}
            </ul>
            <pre data-testid="attendance-report" className="overflow-auto text-xs">
              {report}
            </pre>
          </>
        ) : null}
      </section>

      {call && step ? <ApiOutcome step={step} status={call.status} body={call.body} identifier={identifier ?? (readCode(call.body) ? null : "list")} /> : null}
    </main>
  )
}
