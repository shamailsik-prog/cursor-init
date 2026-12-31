import { describe, expect, it } from "vitest"
import { Timestamp } from "firebase-admin/firestore"
import { adminDb } from "../src/admin"
import { ROUTES, createRouter } from "../src/http/router"
import { P4_NOTIFICATIONS_COLLECTION } from "../src/p4/notify/collections"
import { pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"

type CallResult = { status: number; body: unknown; headers: Record<string, string> }

async function callRoute(
  method: "GET" | "POST",
  path: string,
  token: string,
  firmId: string,
  data: Record<string, unknown> = {}
): Promise<CallResult> {
  const router = createRouter(ROUTES)
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "x-firm-id": firmId,
    "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  }
  const { res, out } = mockRes()
  const req = { method, path, headers, body: {}, query: data, ip: "127.0.0.1" }
  await router(req as never, res as never)
  return { status: out.status, body: out.body, headers: out.headers }
}

function errorCode(body: unknown): string {
  if (body === null || typeof body !== "object") return ""
  const err = (body as { error?: { code?: unknown } }).error
  return err && typeof err.code === "string" ? err.code : ""
}

describe.skipIf(!EMULATORS)("L4.8 command dashboard routes (emulator)", () => {
  async function seed() {
    const firmId = uniq("l48-firm")
    const matterId = uniq("l48-matter")
    const hiddenMatter = uniq("l48-hidden")
    const privMatter = uniq("l48-priv")
    await adminDb().collection("firms").doc(firmId).set({ name: "L48 firm", plan: "internal", dataResidency: "PK" })
    const assoc = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
    const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
    const intern = await mintIdToken({ firmId, role: "intern", clearanceLevel: "internal" })
    const client = await mintIdToken({ firmId, role: "client", clearanceLevel: "confidential" })
    const accounts = await mintIdToken({ firmId, role: "accounts", clearanceLevel: "internal" })
    const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })

    await adminDb().collection("matters").doc(matterId).set({
      firmId,
      title: "Synthetic dashboard matter",
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("matters").doc(hiddenMatter).set({
      firmId,
      title: "Synthetic hidden matter",
      classification: "confidential",
      status: "open",
    })
    await adminDb().collection("matters").doc(privMatter).set({
      firmId,
      title: "Synthetic privileged matter",
      classification: "privileged",
      status: "open",
    })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${assoc.uid}`)
      .set({ firmId, matterId, userId: assoc.uid })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid })
    await adminDb()
      .collection("matter_members")
      .doc(`${privMatter}_${assoc.uid}`)
      .set({ firmId, matterId: privMatter, userId: assoc.uid })
    await adminDb()
      .collection("matter_members")
      .doc(`${hiddenMatter}_${outsider.uid}`)
      .set({ firmId, matterId: hiddenMatter, userId: outsider.uid })

    const now = Date.now()
    const todayKey = pktDayKey(now)
    const tomorrowKey = pktDayKey(pktDayStartMs(todayKey) + 24 * 60 * 60 * 1000)
    const todayStart = pktDayStartMs(todayKey)
    const tomorrowStart = pktDayStartMs(tomorrowKey)

    const ownToday = uniq("app-own")
    const hiddenToday = uniq("app-hid")
    const privToday = uniq("app-priv")
    const tomorrowApp = uniq("app-tom")
    await adminDb()
      .collection("court_appearances")
      .doc(ownToday)
      .set({
        firmId,
        matterId,
        briefHolderId: assoc.uid,
        briefHolderInitials: "AA",
        scheduledAt: Timestamp.fromMillis(todayStart + 10 * 60 * 60 * 1000),
        dayKey: todayKey,
        classification: "internal",
        court: "City Courts",
        bench: "SB-I",
      })
    await adminDb()
      .collection("court_appearances")
      .doc(hiddenToday)
      .set({
        firmId,
        matterId: hiddenMatter,
        briefHolderId: outsider.uid,
        briefHolderInitials: "OO",
        scheduledAt: Timestamp.fromMillis(todayStart + 11 * 60 * 60 * 1000),
        dayKey: todayKey,
        classification: "internal",
        court: "City Courts",
        bench: "SB-II",
      })
    await adminDb()
      .collection("court_appearances")
      .doc(privToday)
      .set({
        firmId,
        matterId: privMatter,
        briefHolderId: assoc.uid,
        briefHolderInitials: "AA",
        scheduledAt: Timestamp.fromMillis(todayStart + 12 * 60 * 60 * 1000),
        dayKey: todayKey,
        classification: "privileged",
        court: "High Court",
        bench: "DB-I",
      })
    await adminDb()
      .collection("court_appearances")
      .doc(tomorrowApp)
      .set({
        firmId,
        matterId,
        briefHolderId: assoc.uid,
        briefHolderInitials: "AA",
        scheduledAt: Timestamp.fromMillis(tomorrowStart + 10 * 60 * 60 * 1000),
        dayKey: tomorrowKey,
        classification: "internal",
        court: "City Courts",
        bench: "SB-III",
      })

    const openFu = uniq("fu-open")
    const resolvedFu = uniq("fu-res")
    const unknownFu = uniq("fu-unk")
    await adminDb().collection("follow_ups").doc(openFu).set({
      firmId,
      matterId,
      kind: "limitation_alert",
      status: "open",
      classification: "confidential",
      dueOn: "2026-12-31",
    })
    await adminDb().collection("follow_ups").doc(resolvedFu).set({
      firmId,
      matterId,
      kind: "limitation_alert",
      status: "resolved",
      classification: "confidential",
      dueOn: "2026-12-30",
    })
    await adminDb().collection("follow_ups").doc(unknownFu).set({
      firmId,
      matterId,
      kind: "limitation_alert",
      status: "maybe",
      classification: "confidential",
      dueOn: "2026-12-29",
    })

    const draftAwait = uniq("draft-a")
    const draftApproved = uniq("draft-ok")
    await adminDb().collection("drafts").doc(draftAwait).set({
      firmId,
      matterId,
      title: "Synthetic plaint",
      status: "draft",
      classification: "confidential",
      currentVersion: 1,
      locked: false,
    })
    await adminDb().collection("draft_versions").doc(`${draftAwait}_1`).set({
      firmId,
      draftId: draftAwait,
      version: 1,
      classification: "confidential",
    })
    await adminDb().collection("drafts").doc(draftApproved).set({
      firmId,
      matterId,
      title: "Approved synthetic",
      status: "approved",
      classification: "confidential",
      currentVersion: 1,
      locked: true,
    })
    await adminDb().collection("draft_versions").doc(`${draftApproved}_1`).set({
      firmId,
      draftId: draftApproved,
      version: 1,
      classification: "confidential",
    })

    await adminDb()
      .collection("firm_style_profiles")
      .doc(`${firmId}_firm`)
      .set({
        firmId,
        scope: "firm",
        status: "draft",
        classification: "internal",
        partnerUserId: null,
        createdAt: Timestamp.fromMillis(now - 3 * 24 * 60 * 60 * 1000),
      })
    await adminDb()
      .collection("knowledge_sources")
      .doc(uniq("ks-firm"))
      .set({
        firmId,
        title: "Firm notes",
        kind: "paste",
        scope: "firm",
        matterId: null,
        classification: "internal",
        status: "ready",
        createdAt: Timestamp.fromMillis(now - 2 * 24 * 60 * 60 * 1000),
      })
    await adminDb()
      .collection("knowledge_sources")
      .doc(uniq("ks-hidden"))
      .set({
        firmId,
        title: "Hidden matter source",
        kind: "paste",
        scope: "matter",
        matterId: hiddenMatter,
        classification: "internal",
        status: "ready",
        createdAt: Timestamp.fromMillis(now),
      })
    await adminDb()
      .collection("knowledge_sources")
      .doc(uniq("ks-noscape"))
      .set({
        firmId,
        title: "Missing matterId firm source",
        kind: "paste",
        scope: "firm",
        classification: "internal",
        status: "ready",
        createdAt: Timestamp.fromMillis(now),
      })

    return {
      firmId,
      matterId,
      hiddenMatter,
      privMatter,
      assoc,
      partner,
      intern,
      client,
      accounts,
      outsider,
      ownToday,
      hiddenToday,
      privToday,
      tomorrowApp,
      openFu,
      resolvedFu,
      draftAwait,
      draftApproved,
      todayKey,
      tomorrowKey,
    }
  }

  it("associate dashboard is 200, Asia/Karachi, hides other-matter items, and writes no p4_notifications", async () => {
    const s = await seed()
    const listed = await callRoute("GET", "/api/platform/dashboard/getDashboard", s.assoc.token, s.firmId)
    expect(listed.status).toBe(200)
    expect(listed.headers["cache-control"]).toBe("no-store")
    const body = listed.body as {
      timezone: string
      role: string
      dayKey: string
      tomorrowKey: string
      reviewBanner: string
      notices: { available: boolean; items: Array<{ kind: string }> }
      outstanding: { available: boolean; followUps: Array<{ followUpId: string; status: string }>; drafts: Array<{ draftId: string; status: string }> }
      today: { available: boolean; items: Array<{ appearanceId: string; matterId: string }> }
      tomorrow: { available: boolean; items: Array<{ appearanceId: string }> }
      roster: { available: boolean; items: Array<{ appearanceId: string; own: boolean }> }
      learning: {
        available: boolean
        styleProfiles: { count: number }
        knowledgeSources: { count: number }
        note: string
      }
      quickActions: Array<{ href: string }>
    }
    expect(body.timezone).toBe("Asia/Karachi")
    expect(body.role).toBe("associate")
    expect(body.dayKey).toBe(s.todayKey)
    expect(body.tomorrowKey).toBe(s.tomorrowKey)
    expect(body.reviewBanner).toContain("[REQUIRES VERIFICATION]")
    expect(body.notices.available).toBe(true)
    expect(body.outstanding.available).toBe(true)
    expect(body.today.available).toBe(true)
    expect(body.tomorrow.available).toBe(true)
    expect(body.roster.available).toBe(true)
    expect(body.learning.available).toBe(true)
    expect(body.today.items.map((i) => i.appearanceId)).toEqual([s.ownToday])
    expect(body.today.items.some((i) => i.appearanceId === s.hiddenToday)).toBe(false)
    expect(body.today.items.some((i) => i.appearanceId === s.privToday)).toBe(false)
    expect(body.tomorrow.items.map((i) => i.appearanceId)).toEqual([s.tomorrowApp])
    expect(body.outstanding.followUps.map((f) => f.followUpId)).toEqual([s.openFu])
    expect(body.outstanding.drafts.map((d) => d.draftId)).toEqual([s.draftAwait])
    expect(body.learning.styleProfiles.count).toBe(1)
    expect(body.learning.knowledgeSources.count).toBe(1)
    expect(body.learning.note).toContain("[REQUIRES VERIFICATION]")
    expect(body.quickActions.every((a) => !/whatsapp|sms/i.test(a.href))).toBe(true)
    const stored = await adminDb().collection(P4_NOTIFICATIONS_COLLECTION).where("firmId", "==", s.firmId).limit(5).get()
    expect(stored.size).toBe(0)
  })

  it("intern, client and accounts receive 404 not_found with no dashboard body", async () => {
    const s = await seed()
    for (const token of [s.intern.token, s.client.token, s.accounts.token]) {
      const res = await callRoute("GET", "/api/platform/dashboard/getDashboard", token, s.firmId)
      expect(res.status).toBe(404)
      expect(errorCode(res.body)).toBe("not_found")
      expect(JSON.stringify(res.body)).not.toContain(s.matterId)
    }
  })

  it("inactive membership (false, null, yes) is excluded; missing active is included", async () => {
    const s = await seed()
    const paused = await mintIdToken({ firmId: s.firmId, role: "associate", clearanceLevel: "confidential" })
    const yes = await mintIdToken({ firmId: s.firmId, role: "associate", clearanceLevel: "confidential" })
    const nulled = await mintIdToken({ firmId: s.firmId, role: "associate", clearanceLevel: "confidential" })
    await adminDb()
      .collection("matter_members")
      .doc(`${s.matterId}_${paused.uid}`)
      .set({ firmId: s.firmId, matterId: s.matterId, userId: paused.uid, active: false })
    await adminDb()
      .collection("matter_members")
      .doc(`${s.matterId}_${yes.uid}`)
      .set({ firmId: s.firmId, matterId: s.matterId, userId: yes.uid, active: "yes" })
    await adminDb()
      .collection("matter_members")
      .doc(`${s.matterId}_${nulled.uid}`)
      .set({ firmId: s.firmId, matterId: s.matterId, userId: nulled.uid, active: null })

    for (const token of [paused.token, yes.token, nulled.token]) {
      const res = await callRoute("GET", "/api/platform/dashboard/getOutstanding", token, s.firmId)
      expect(res.status).toBe(200)
      const body = res.body as { followUps: unknown[]; drafts: unknown[] }
      expect(body.followUps).toEqual([])
      expect(body.drafts).toEqual([])
    }

    const canonical = await callRoute("GET", "/api/platform/dashboard/getOutstanding", s.assoc.token, s.firmId)
    const ok = canonical.body as { followUps: Array<{ followUpId: string }>; drafts: Array<{ draftId: string }> }
    expect(ok.followUps.map((f) => f.followUpId)).toEqual([s.openFu])
    expect(ok.drafts.map((d) => d.draftId)).toEqual([s.draftAwait])
  })

  it("a draft version upgraded above clearance is hidden", async () => {
    const s = await seed()
    await adminDb().collection("draft_versions").doc(`${s.draftAwait}_1`).set(
      { firmId: s.firmId, draftId: s.draftAwait, version: 1, classification: "privileged" },
      { merge: true }
    )
    const res = await callRoute("GET", "/api/platform/dashboard/getOutstanding", s.assoc.token, s.firmId)
    expect(res.status).toBe(200)
    const body = res.body as { drafts: Array<{ draftId: string }> }
    expect(body.drafts.map((d) => d.draftId)).not.toContain(s.draftAwait)
  })

  it("associate roster lists own appearances first", async () => {
    const s = await seed()
    const peerApp = uniq("app-peer")
    const todayStart = pktDayStartMs(s.todayKey)
    await adminDb()
      .collection("matter_members")
      .doc(`${s.matterId}_${s.partner.uid}`)
      .set({ firmId: s.firmId, matterId: s.matterId, userId: s.partner.uid })
    await adminDb()
      .collection("court_appearances")
      .doc(peerApp)
      .set({
        firmId: s.firmId,
        matterId: s.matterId,
        briefHolderId: s.partner.uid,
        briefHolderInitials: "PP",
        scheduledAt: Timestamp.fromMillis(todayStart + 8 * 60 * 60 * 1000),
        dayKey: s.todayKey,
        classification: "internal",
        court: "City Courts",
        bench: "SB-0",
      })
    const res = await callRoute("GET", "/api/platform/dashboard/getRosterPanel", s.assoc.token, s.firmId)
    expect(res.status).toBe(200)
    const body = res.body as { role: string; items: Array<{ appearanceId: string; own: boolean }> }
    expect(body.role).toBe("associate")
    expect(body.items[0]?.own).toBe(true)
    expect(body.items[0]?.appearanceId).toBe(s.ownToday)
  })

  it("getTomorrow and getLearningStats return Cache-Control no-store", async () => {
    const s = await seed()
    const tomorrow = await callRoute("GET", "/api/platform/dashboard/getTomorrow", s.assoc.token, s.firmId)
    expect(tomorrow.status).toBe(200)
    expect(tomorrow.headers["cache-control"]).toBe("no-store")
    const body = tomorrow.body as { items: Array<{ appearanceId: string }>; timezone: string }
    expect(body.timezone).toBe("Asia/Karachi")
    expect(body.items.map((i) => i.appearanceId)).toEqual([s.tomorrowApp])
    const learning = await callRoute("GET", "/api/platform/dashboard/getLearningStats", s.assoc.token, s.firmId)
    expect(learning.status).toBe(200)
    expect(learning.headers["cache-control"]).toBe("no-store")
    const stats = learning.body as { knowledgeSources: { count: number }; styleProfiles: { count: number } }
    expect(stats.styleProfiles.count).toBe(1)
    expect(stats.knowledgeSources.count).toBe(1)
  })

  it("cross-firm X-Firm-Id is refused", async () => {
    const s = await seed()
    const other = uniq("l48-other-firm")
    await adminDb().collection("firms").doc(other).set({ name: "Other", plan: "internal", dataResidency: "PK" })
    const res = await callRoute("GET", "/api/platform/dashboard/getDashboard", s.assoc.token, other)
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(res.body)).not.toContain(s.matterId)
  })
})
