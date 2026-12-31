"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Notice = {
  notificationId: string
  kind: string
  priority: string
  title: string
  matterId: string | null
  read: boolean
  occurredAt: string | null
  quietSuppressed: boolean
}

type Listed = {
  notifications: Notice[]
  unreadCount: number
  quietHoursActive: boolean
  timezone: string
}

function asListed(body: unknown): Listed | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  if (!Array.isArray(rec.notifications) || typeof rec.unreadCount !== "number") return null
  return rec as unknown as Listed
}

export default function NotificationsPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [priority, setPriority] = useState("")
  const [quietStart, setQuietStart] = useState("22:00")
  const [quietEnd, setQuietEnd] = useState("07:00")
  const [listCall, setListCall] = useState<LawyerCall | null>(null)
  const [readCall, setReadCall] = useState<LawyerCall | null>(null)
  const [prefsCall, setPrefsCall] = useState<LawyerCall | null>(null)
  const [shown, setShown] = useState<Listed | null>(null)
  const [busy, setBusy] = useState(false)

  async function refresh(nextPriority = priority) {
    if (!signedIn) return
    setBusy(true)
    const query: Record<string, string> = {}
    if (nextPriority) query.priority = nextPriority
    const next = await getFunction(auth, "/api/platform/notify/getNotifications", query)
    setListCall(next)
    if (next.ok) setShown(asListed(next.body))
    setBusy(false)
  }

  async function onFilter(event: FormEvent) {
    event.preventDefault()
    await refresh(priority)
  }

  async function onMarkRead(notificationId: string) {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/platform/notify/markRead", { notificationId })
    setReadCall(next)
    setBusy(false)
    if (next.ok) await refresh()
  }

  async function onSavePrefs(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/platform/notify/setChannelPrefs", {
      channels: { in_app: true },
      quietHours: { start: quietStart, end: quietEnd, timezone: "Asia/Karachi" },
    })
    setPrefsCall(next)
    setBusy(false)
    if (next.ok) await refresh()
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold" data-testid="notifications-heading">
        Notification centre
      </h1>
      <p className="text-sm">In-app notices for hearings, deadlines, court check-outs and drafts. WhatsApp, SMS and email stay off.</p>
      {!ready ? <p>Loading session…</p> : null}
      {ready && !signedIn ? <p data-testid="notifications-signed-out">Sign in to read notices.</p> : null}

      <form className="flex flex-wrap items-end gap-2" onSubmit={onFilter}>
        <label className="flex flex-col gap-1 text-sm">
          Priority
          <select
            className="rounded border px-2 py-1"
            data-testid="notifications-priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="">All</option>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </select>
        </label>
        <Button type="submit" data-testid="notifications-refresh" disabled={!signedIn || busy}>
          Refresh
        </Button>
      </form>

      {shown ? (
        <p data-testid="notifications-unread">
          Unread {shown.unreadCount}
          {shown.quietHoursActive ? " · quiet hours (Asia/Karachi)" : ""}
        </p>
      ) : null}

      <ul className="flex flex-col gap-2" data-testid="notifications-list">
        {(shown?.notifications ?? []).map((notice) => (
          <li key={notice.notificationId} className="rounded border p-3" data-testid={`notice-${notice.kind}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">{notice.title}</p>
                <p className="text-sm">
                  {notice.kind} · {notice.priority}
                  {notice.read ? " · read" : " · unread"}
                  {notice.quietSuppressed ? " · held for quiet hours" : ""}
                </p>
              </div>
              {!notice.read ? (
                <Button type="button" data-testid="notifications-mark-read" disabled={busy} onClick={() => onMarkRead(notice.notificationId)}>
                  Mark read
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <form className="flex flex-col gap-2" onSubmit={onSavePrefs}>
        <h2 className="text-lg font-medium">In-app preferences</h2>
        <p className="text-sm">Quiet hours use Asia/Karachi. High-priority notices still count while quiet hours are active.</p>
        <div className="flex flex-wrap gap-2">
          <label className="flex flex-col gap-1 text-sm">
            Quiet start
            <Input data-testid="notifications-quiet-start" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Quiet end
            <Input data-testid="notifications-quiet-end" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} />
          </label>
        </div>
        <Button type="submit" data-testid="notifications-save-prefs" disabled={!signedIn || busy}>
          Save in-app preferences
        </Button>
      </form>

      {listCall ? <ApiOutcome step="list" status={listCall.status} body={listCall.body} identifier={null} /> : null}
      {readCall ? <ApiOutcome step="read" status={readCall.status} body={readCall.body} identifier={null} /> : null}
      {prefsCall ? <ApiOutcome step="prefs" status={prefsCall.status} body={prefsCall.body} identifier={null} /> : null}
    </main>
  )
}
