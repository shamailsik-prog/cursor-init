"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type PanelState = { available?: boolean; truncated?: boolean; items?: unknown[]; followUps?: unknown[]; drafts?: unknown[] }

function asRecord(body: unknown): Record<string, unknown> | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  return body as Record<string, unknown>
}

function panelUnavailable(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  return (value as { available?: unknown }).available === false
}

function truncated(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  return (value as { truncated?: unknown }).truncated === true
}

export default function CommandDashboardPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [dashCall, setDashCall] = useState<LawyerCall | null>(null)
  const [outCall, setOutCall] = useState<LawyerCall | null>(null)
  const [tomorrowCall, setTomorrowCall] = useState<LawyerCall | null>(null)
  const [rosterCall, setRosterCall] = useState<LawyerCall | null>(null)
  const [learnCall, setLearnCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  const shown = dashCall?.ok ? asRecord(dashCall.body) : null

  async function refresh(event?: FormEvent) {
    event?.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/platform/dashboard/getDashboard", {})
    setDashCall(next)
    setBusy(false)
  }

  async function loadPanel(
    path: string,
    setCall: (call: LawyerCall) => void
  ) {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, path, {})
    setCall(next)
    setBusy(false)
  }

  const notices = shown && typeof shown.notices === "object" ? (shown.notices as PanelState) : null
  const outstanding = shown && typeof shown.outstanding === "object" ? (shown.outstanding as PanelState) : null
  const today = shown && typeof shown.today === "object" ? (shown.today as PanelState) : null
  const tomorrow = shown && typeof shown.tomorrow === "object" ? (shown.tomorrow as PanelState) : null
  const roster = shown && typeof shown.roster === "object" ? (shown.roster as PanelState) : null
  const learning = shown && typeof shown.learning === "object" ? (shown.learning as Record<string, unknown>) : null
  const actions = Array.isArray(shown?.quickActions) ? (shown.quickActions as Array<{ id: string; href: string; label: string }>) : []

  return (
    <main className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold" data-testid="dashboard-heading">
        Command dashboard
      </h1>
      <p className="text-sm" data-testid="dashboard-timezone">
        Asia/Karachi. In-app only. No WhatsApp, SMS, or court dispatch. Any legal point is [REQUIRES VERIFICATION].
      </p>
      {!ready ? <p>Loading session…</p> : null}
      {ready && !signedIn ? <p data-testid="dashboard-signed-out">Sign in to read the dashboard.</p> : null}

      <form className="flex flex-wrap gap-2" onSubmit={refresh}>
        <Button type="submit" data-testid="dashboard-refresh" disabled={!signedIn || busy}>
          Load dashboard
        </Button>
        <Button
          type="button"
          data-testid="dashboard-outstanding"
          disabled={!signedIn || busy}
          onClick={() => void loadPanel("/api/platform/dashboard/getOutstanding", setOutCall)}
        >
          Outstanding
        </Button>
        <Button
          type="button"
          data-testid="dashboard-tomorrow"
          disabled={!signedIn || busy}
          onClick={() => void loadPanel("/api/platform/dashboard/getTomorrow", setTomorrowCall)}
        >
          Tomorrow
        </Button>
        <Button
          type="button"
          data-testid="dashboard-roster"
          disabled={!signedIn || busy}
          onClick={() => void loadPanel("/api/platform/dashboard/getRosterPanel", setRosterCall)}
        >
          Roster
        </Button>
        <Button
          type="button"
          data-testid="dashboard-learning"
          disabled={!signedIn || busy}
          onClick={() => void loadPanel("/api/platform/dashboard/getLearningStats", setLearnCall)}
        >
          Learning
        </Button>
      </form>

      {shown ? (
        <p data-testid="dashboard-meta">
          Role {String(shown.role)} · {String(shown.dayKey)} / {String(shown.tomorrowKey)} · {String(shown.timezone)}
        </p>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-notices">
          <h2 className="font-medium">Notifications</h2>
          {panelUnavailable(shown.notices) ? (
            <p data-testid="dashboard-notices-unavailable">Unavailable</p>
          ) : (
            <p>
              {(notices?.items ?? []).length} notices
              {truncated(shown.notices) ? " · truncated" : ""}
            </p>
          )}
        </section>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-outstanding-panel">
          <h2 className="font-medium">Outstanding</h2>
          {panelUnavailable(shown.outstanding) ? (
            <p data-testid="dashboard-outstanding-unavailable">Unavailable</p>
          ) : (
            <p>
              {(outstanding?.followUps ?? []).length} follow-ups · {(outstanding?.drafts ?? []).length} drafts awaiting
              approval
              {truncated(shown.outstanding) ? " · truncated" : ""}
            </p>
          )}
        </section>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-today">
          <h2 className="font-medium">Today</h2>
          {panelUnavailable(shown.today) ? (
            <p data-testid="dashboard-today-unavailable">Unavailable</p>
          ) : (
            <p>
              {(today?.items ?? []).length} appearances
              {truncated(shown.today) ? " · truncated" : ""}
            </p>
          )}
        </section>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-tomorrow-panel">
          <h2 className="font-medium">Tomorrow</h2>
          {panelUnavailable(shown.tomorrow) ? (
            <p data-testid="dashboard-tomorrow-unavailable">Unavailable</p>
          ) : (
            <p>
              {(tomorrow?.items ?? []).length} appearances
              {truncated(shown.tomorrow) ? " · truncated" : ""}
            </p>
          )}
        </section>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-roster-panel">
          <h2 className="font-medium">Appearance roster</h2>
          {panelUnavailable(shown.roster) ? (
            <p data-testid="dashboard-roster-unavailable">Unavailable</p>
          ) : (
            <p>
              {(roster?.items ?? []).length} listed
              {truncated(shown.roster) ? " · truncated" : ""}
            </p>
          )}
        </section>
      ) : null}

      {shown ? (
        <section data-testid="dashboard-learning-panel">
          <h2 className="font-medium">Learning</h2>
          {panelUnavailable(shown.learning) ? (
            <p data-testid="dashboard-learning-unavailable">Unavailable</p>
          ) : (
            <p data-testid="dashboard-learning-counts">
              Style profiles {String((learning?.styleProfiles as { count?: number } | undefined)?.count ?? 0)} · Knowledge
              sources {String((learning?.knowledgeSources as { count?: number } | undefined)?.count ?? 0)}
            </p>
          )}
        </section>
      ) : null}

      {actions.length > 0 ? (
        <nav className="flex flex-wrap gap-3 text-sm" data-testid="dashboard-quick-actions">
          {actions.map((action) => (
            <Link key={action.id} href={action.href}>
              {action.label}
            </Link>
          ))}
        </nav>
      ) : null}

      {dashCall ? <ApiOutcome step="dashboard" status={dashCall.status} body={dashCall.body} identifier="dashboard" /> : null}
      {outCall ? <ApiOutcome step="outstanding" status={outCall.status} body={outCall.body} identifier="outstanding" /> : null}
      {tomorrowCall ? (
        <ApiOutcome step="tomorrow" status={tomorrowCall.status} body={tomorrowCall.body} identifier="tomorrow" />
      ) : null}
      {rosterCall ? <ApiOutcome step="roster" status={rosterCall.status} body={rosterCall.body} identifier="roster" /> : null}
      {learnCall ? <ApiOutcome step="learning" status={learnCall.status} body={learnCall.body} identifier="learning" /> : null}
    </main>
  )
}
