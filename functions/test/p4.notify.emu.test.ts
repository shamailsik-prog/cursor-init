import { randomUUID } from "node:crypto"
import { describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminAuth, adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import { notificationDocId } from "../src/p4/notify/derive"

type CallResult = { status: number; body: unknown; headers: Record<string, string> }

async function callRoute(
  method: "GET" | "POST",
  path: string,
  token: string,
  firmId: string,
  data: Record<string, unknown>,
  idempotencyKey?: string
): Promise<CallResult> {
  const router = createRouter(ROUTES)
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "x-firm-id": firmId,
    "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  }
  if (method === "POST") {
    headers["content-type"] = "application/json"
    headers["idempotency-key"] = idempotencyKey ?? randomUUID()
  }
  const { res, out } = mockRes()
  const req =
    method === "GET"
      ? { method, path, headers, body: {}, query: data, ip: "127.0.0.1" }
      : { method, path, headers, body: data, rawBody: Buffer.from(JSON.stringify(data)), ip: "127.0.0.1" }
  await router(req as never, res as never)
  return { status: out.status, body: out.body, headers: out.headers }
}

describe.skipIf(!EMULATORS)("P4 notification centre routes (emulator)", () => {
  async function seed() {
    const firmId = uniq("p4-firm")
    const matterId = uniq("p4-matter")
    const otherMatter = uniq("p4-other")
    const privMatter = uniq("p4-priv")
    await adminDb().collection("firms").doc(firmId).set({ name: "P4 firm", plan: "internal", dataResidency: "PK" })
    const holder = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic hearing matter",
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("matters").doc(otherMatter).set({
      firmId,
      title: "Synthetic other matter",
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("matters").doc(privMatter).set({
      firmId,
      title: "Synthetic privileged matter",
      classification: "privileged",
      status: "open",
    })
    await adminDb().collection("matter_members").doc(`${matterId}_${holder.uid}`).set({ firmId, matterId, userId: holder.uid })
    await adminDb().collection("matter_members").doc(`${privMatter}_${holder.uid}`).set({
      firmId,
      matterId: privMatter,
      userId: holder.uid,
    })
    await adminDb().collection("matter_members").doc(`${privMatter}_${intern.uid}`).set({
      firmId,
      matterId: privMatter,
      userId: intern.uid,
    })
    await adminDb().collection("matter_members").doc(`${otherMatter}_${outsider.uid}`).set({
      firmId,
      matterId: otherMatter,
      userId: outsider.uid,
    })

    const hearingId = uniq("hearing")
    const checkoutId = uniq("checkout")
    const draftEventId = uniq("draft-ev")
    const deadlineId = uniq("deadline")
    const hiddenHearing = uniq("hidden-hearing")
    const now = Date.now()

    await adminDb().collection("court_appearances").doc(hearingId).set({
      firmId,
      matterId,
      briefHolderId: holder.uid,
      scheduledAt: Timestamp.fromMillis(now + 2 * 60 * 60 * 1000),
      classification: "internal",
      court: "City Courts",
      bench: "SB-I",
    })
    await adminDb().collection("court_appearances").doc(hiddenHearing).set({
      firmId,
      matterId: otherMatter,
      briefHolderId: holder.uid,
      scheduledAt: Timestamp.fromMillis(now + 3 * 60 * 60 * 1000),
      classification: "internal",
      court: "City Courts",
      bench: "SB-II",
    })
    await adminDb().collection("court_presence_events").doc(checkoutId).set({
      firmId,
      type: "court.checkout",
      advocateId: holder.uid,
      casesAttended: [matterId],
      classification: "internal",
      at: Timestamp.fromMillis(now - 60_000),
    })
    await adminDb().collection("events").doc(draftEventId).set({
      name: "draft.approved",
      firmId,
      payload: { draftId: "draft-1", matterId, documentTypeId: "plaint", version: 1 },
      classification: "confidential",
      occurredAt: Timestamp.fromMillis(now - 120_000),
    })
    await adminDb().collection("follow_ups").doc(deadlineId).set({
      firmId,
      matterId,
      kind: "limitation_alert",
      status: "open",
      classification: "confidential",
      dueOn: "2026-12-31",
      deadline: "2027-01-15",
    })
    await adminDb().collection("events").doc(uniq("priv-draft")).set({
      name: "draft.autosaved",
      firmId,
      payload: { draftId: "draft-priv", matterId: privMatter, documentTypeId: "plaint", version: 1 },
      classification: "privileged",
      occurredAt: Timestamp.fromMillis(now - 30_000),
    })

    return { firmId, matterId, otherMatter, privMatter, holder, outsider, intern, hearingId, checkoutId, draftEventId, deadlineId, hiddenHearing }
  }

  it("lists derived in-app notices with unread count and hides cross-matter and above-clearance rows", async () => {
    const s = await seed()
    const listed = await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, {})
    expect(listed.status).toBe(200)
    expect(listed.headers["cache-control"]).toBe("no-store")
    const body = listed.body as {
      notifications: Array<{ kind: string; matterId: string | null; title: string; read: boolean; priority: string }>
      unreadCount: number
      timezone: string
      prefs: { channels: { in_app: true } }
    }
    const kinds = body.notifications.map((n) => n.kind).sort()
    expect(kinds).toEqual(["court_checkout", "deadline", "draft", "hearing"])
    expect(body.notifications.every((n) => n.matterId === s.matterId)).toBe(true)
    expect(body.notifications.some((n) => n.matterId === s.otherMatter)).toBe(false)
    expect(body.notifications.map((n) => n.title).sort()).toEqual([
      "Court check-out recorded",
      "Deadline approaching",
      "Draft approved",
      "Hearing scheduled",
    ])
    expect(body.unreadCount).toBe(4)
    expect(body.timezone).toBe("Asia/Karachi")
    expect(body.prefs.channels).toEqual({ in_app: true })
    expect(JSON.stringify(body)).not.toContain(s.privMatter)

    const internList = await callRoute("GET", "/api/platform/notify/getNotifications", s.intern.token, s.firmId, {})
    expect(internList.status).toBe(200)
    expect((internList.body as { notifications: unknown[] }).notifications).toEqual([])
    expect((internList.body as { unreadCount: number }).unreadCount).toBe(0)
  })

  it("filters by priority and marks one notice read", async () => {
    const s = await seed()
    await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, {})
    const high = await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, { priority: "high" })
    expect(high.status).toBe(200)
    const highBody = high.body as { notifications: Array<{ kind: string; priority: string }> }
    expect(highBody.notifications.every((n) => n.priority === "high")).toBe(true)
    expect(highBody.notifications.map((n) => n.kind).sort()).toEqual(["deadline", "hearing"])

    const hearingNotice = notificationDocId(s.firmId, s.holder.uid, "hearing", s.hearingId)
    const marked = await callRoute("POST", "/api/platform/notify/markRead", s.holder.token, s.firmId, {
      notificationId: hearingNotice,
    })
    expect(marked.status).toBe(200)
    expect(marked.body).toMatchObject({
      matterId: s.matterId,
      classification: "confidential",
      notification: { notificationId: hearingNotice, read: true, title: "Hearing scheduled" },
    })

    const after = await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, {})
    expect((after.body as { unreadCount: number }).unreadCount).toBe(3)
  })

  it("returns 404 when marking a notice the caller cannot see", async () => {
    const s = await seed()
    await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, {})
    const hearingNotice = notificationDocId(s.firmId, s.holder.uid, "hearing", s.hearingId)
    const peer = await callRoute("POST", "/api/platform/notify/markRead", s.outsider.token, s.firmId, {
      notificationId: hearingNotice,
    })
    expect(peer.status).toBe(404)
    expect(peer.body).toEqual({ error: { code: "not_found" } })

    const missing = await callRoute("POST", "/api/platform/notify/markRead", s.holder.token, s.firmId, {
      notificationId: "0".repeat(64),
    })
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({ error: { code: "not_found" } })
  })

  it("stores in-app prefs and quiet hours, and rejects WhatsApp SMS and email with 400", async () => {
    const s = await seed()
    const saved = await callRoute("POST", "/api/platform/notify/setChannelPrefs", s.holder.token, s.firmId, {
      channels: { in_app: true },
      quietHours: { start: "22:00", end: "07:00", timezone: "Asia/Karachi" },
    })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({
      prefs: {
        channels: { in_app: true },
        quietHours: { start: "22:00", end: "07:00" },
        timezone: "Asia/Karachi",
      },
    })

    for (const channel of ["whatsapp", "sms", "email"]) {
      const refused = await callRoute("POST", "/api/platform/notify/setChannelPrefs", s.holder.token, s.firmId, { channel })
      expect(refused.status).toBe(400)
      expect(refused.body).toEqual({ error: { code: "channel_disabled" } })
    }
  })

  it("F09: markRead same-key replay returns no notice content after clearance drop or membership removal", async () => {
    const s = await seed()
    await callRoute("GET", "/api/platform/notify/getNotifications", s.holder.token, s.firmId, {})
    const hearingNotice = notificationDocId(s.firmId, s.holder.uid, "hearing", s.hearingId)
    const key = randomUUID()
    const first = await callRoute(
      "POST",
      "/api/platform/notify/markRead",
      s.holder.token,
      s.firmId,
      { notificationId: hearingNotice },
      key
    )
    expect(first.status).toBe(200)
    expect(JSON.stringify(first.body)).toContain("Hearing scheduled")

    await adminDb().collection("users").doc(s.holder.uid).update({ clearanceLevel: "public" })
    await adminAuth().setCustomUserClaims(s.holder.uid, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "public",
    })
    const loweredRes = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.holder.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const loweredToken = ((await loweredRes.json()) as { idToken: string }).idToken
    const lowered = await callRoute(
      "POST",
      "/api/platform/notify/markRead",
      loweredToken,
      s.firmId,
      { notificationId: hearingNotice },
      key
    )
    expect(lowered.status).toBe(404)
    expect(JSON.stringify(lowered.body)).not.toContain("Hearing scheduled")
    expect(lowered.body).toEqual({ error: { code: "not_found" } })

    await adminDb().collection("users").doc(s.holder.uid).update({ clearanceLevel: "confidential" })
    await adminAuth().setCustomUserClaims(s.holder.uid, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "confidential",
    })
    const restoredRes = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.holder.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const restoredToken = ((await restoredRes.json()) as { idToken: string }).idToken

    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.holder.uid}`).delete()
    const replay = await callRoute(
      "POST",
      "/api/platform/notify/markRead",
      restoredToken,
      s.firmId,
      { notificationId: hearingNotice },
      key
    )
    expect(replay.status).toBe(404)
    expect(JSON.stringify(replay.body)).not.toContain("Hearing scheduled")
    expect(replay.body).toEqual({ error: { code: "not_found" } })
  })
})
