/**
 * L2.2 associate roster routes. Synthetic data only. Provider keys are cleared.
 */
import { randomUUID } from "node:crypto"
import { Timestamp } from "firebase-admin/firestore"
import { beforeAll, describe, expect, it } from "vitest"
import { docxPlainText } from "@/platform/d3/docxText"
import { adminAuth, adminDb } from "../src/admin"
import { createRouter, ROUTES } from "../src/http/router"
import { idempotencyDocId } from "../src/http/idempotency"
import { EMULATORS, mintIdToken, mockRes, uniq } from "./emu"
import { countReads } from "./readCounter"

beforeAll(() => {
  delete process.env.OPENAI_API_KEY
  delete process.env.ANTHROPIC_API_KEY
})

async function call(
  token: string,
  firmId: string,
  method: "GET" | "POST",
  path: string,
  data: Record<string, unknown>,
  idempotencyKey = ""
) {
  const { res, out } = mockRes()
  await createRouter(ROUTES)(
    {
      method,
      path,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "x-firm-id": firmId,
        "idempotency-key": method === "POST" ? idempotencyKey || randomUUID() : "",
      },
      body: method === "POST" ? data : undefined,
      query: method === "GET" ? data : undefined,
      rawBody: Buffer.from(JSON.stringify(data)),
      ip: "127.0.0.1",
    } as never,
    res as never
  )
  return out
}

async function tokenAfterClearanceDrop(uid: string, email: string, claims: Record<string, unknown>): Promise<string> {
  await adminDb().collection("users").doc(uid).update({ clearanceLevel: claims.clearanceLevel })
  await adminAuth().setCustomUserClaims(uid, claims)
  const res = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "emulator-pass-123", returnSecureToken: true }),
    }
  )
  const body = (await res.json()) as { idToken: string }
  return body.idToken
}

async function seed() {
  const firmId = uniq("l22-firm")
  const matterId = uniq("l22-matter")
  const hiddenId = uniq("l22-hidden")
  await adminDb().collection("firms").doc(firmId).set({ name: "Roster firm", plan: "internal", rateLimits: { general: 1000, p1: 1000 } })
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    title: "Suit 88",
    classification: "confidential",
    status: "live",
  })
  await adminDb().collection("matters").doc(hiddenId).set({
    firmId,
    title: "Hidden matter",
    classification: "privileged",
    status: "live",
  })
  const partner = await mintIdToken({ firmId, role: "partner", clearanceLevel: "privileged-restricted" })
  const associate = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const clerk = await mintIdToken({ firmId, role: "clerk", clearanceLevel: "internal" })
  const outsider = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  const second = await mintIdToken({ firmId, role: "associate", clearanceLevel: "confidential" })
  for (const member of [partner, associate, second]) {
    await adminDb().collection("users").doc(member.uid).update({ initials: member.uid === partner.uid ? "PP" : member.uid === associate.uid ? "SS" : "AK" })
    await adminDb().collection("matter_members").doc(`${matterId}_${member.uid}`).set({
      firmId,
      matterId,
      userId: member.uid,
    })
  }
  await adminDb().collection("users").doc(partner.uid).update({ initials: "PP" })
  await adminDb().collection("matter_members").doc(`${hiddenId}_${partner.uid}`).set({
    firmId,
    matterId: hiddenId,
    userId: partner.uid,
  })
  const appearanceId = uniq("l22-app")
  await adminDb().collection("court_appearances").doc(appearanceId).set({
    firmId,
    matterId,
    court: "City Courts",
    courtKey: "city-courts",
    bench: "SB-I",
    scheduledAt: Timestamp.fromDate(new Date("2026-07-07T04:30:00.000Z")),
    dayKey: "2026-07-06",
    briefHolderId: associate.uid,
    briefHolderInitials: "SS",
    classification: "internal",
  })
  return { firmId, matterId, hiddenId, partner, associate, second, clerk, outsider, appearanceId }
}

describe.skipIf(!EMULATORS)("L2.2 associate roster routes", () => {
  it("marks, carries initials after a move, hides unread matters, and exports the banner", async () => {
    const s = await seed()
    const marked = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    expect(marked.status).toBe(200)
    expect(marked.body).toMatchObject({
      matterId: s.matterId,
      advocateId: s.associate.uid,
      initials: "SS",
      role: "lead",
      classification: "confidential",
    })
    expect(marked.headers["cache-control"]).toBe("no-store")

    const membersBefore = (await adminDb().collection("matter_members").where("matterId", "==", s.matterId).get()).size
    const hiddenMark = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.hiddenId,
      advocateId: s.partner.uid,
      role: "watching",
    })
    expect(hiddenMark.status).toBe(200)
    const membersAfter = (await adminDb().collection("matter_members").where("matterId", "==", s.matterId).get()).size
    expect(membersAfter).toBe(membersBefore)

    const byCourt = await call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(byCourt.status).toBe(200)
    const courtBody = byCourt.body as {
      banner: string
      lines: Array<{ matterId: string; initials: string[]; dayKey: string }>
      groups: Array<{ label: string; lineIndexes: number[] }>
      matterIds: string[]
    }
    expect(courtBody.banner).toContain("[REQUIRES VERIFICATION]")
    expect(courtBody.matterIds).toEqual([s.matterId])
    expect(courtBody.lines[courtBody.groups[0]?.lineIndexes[0] ?? -1]).toMatchObject({ matterId: s.matterId, dayKey: "2026-07-07", initials: ["SS"] })
    expect((byCourt.body as { truncated: boolean }).truncated).toBe(false)

    await adminDb().collection("court_appearances").doc(s.appearanceId).update({
      scheduledAt: Timestamp.fromDate(new Date("2026-07-08T04:30:00.000Z")),
      dayKey: "2026-07-08",
    })
    const moved = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByAssociate", {
      from: "2026-07-08",
      to: "2026-07-08",
    })
    expect(moved.status).toBe(200)
    const movedBody = moved.body as { lines: Array<{ matterId: string; initials: string[] }>; groups: Array<{ lineIndexes: number[] }>; truncated: boolean }
    expect(movedBody.groups.some((group) => group.lineIndexes.some((index) => movedBody.lines[index]?.matterId === s.matterId && movedBody.lines[index]?.initials.includes("SS")))).toBe(true)
    expect(movedBody.truncated).toBe(false)

    const clerkView = await call(s.clerk.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-08",
      to: "2026-07-08",
    })
    expect(clerkView.status).toBe(200)
    expect((clerkView.body as { matterIds: string[] }).matterIds).toEqual([])

    const badDate = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-02-30",
      to: "2026-02-30",
    })
    expect(badDate.status).toBe(400)
    expect(badDate.body).toEqual({ error: { code: "invalid_query" } })

    const badFormat = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/exportRosterSheet", {
      from: "2026-07-08",
      to: "2026-07-08",
      format: "xlsx",
    })
    expect(badFormat.status).toBe(400)
    expect(badFormat.body).toEqual({ error: { code: "invalid_format" } })

    const exported = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/exportRosterSheet", {
      from: "2026-07-08",
      to: "2026-07-08",
      format: "docx",
      groupBy: "court",
    })
    expect(exported.status).toBe(200)
    expect((exported.body as { truncated: boolean }).truncated).toBe(false)
    const docx = Buffer.from((exported.body as { bytesBase64: string }).bytesBase64, "base64")
    const text = docxPlainText(docx)
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).toContain("SS")

    const pdf = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/exportRosterSheet", {
      from: "2026-07-08",
      to: "2026-07-08",
      format: "pdf",
      groupBy: "court",
    })
    expect(pdf.status).toBe(200)
    const pdfText = Buffer.from((pdf.body as { bytesBase64: string }).bytesBase64, "base64").toString("latin1")
    expect(pdfText).toContain("[REQUIRES VERIFICATION]")

    const history = await call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", { matterId: s.matterId })
    expect(history.status).toBe(200)
    expect((history.body as { items: Array<{ kind: string; initials: string }> }).items[0]).toMatchObject({ kind: "mark", initials: "SS" })
    expect((history.body as { truncated: boolean }).truncated).toBe(false)

    const duplicate = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toEqual({ error: { code: "already_marked" } })

    const associateMark = await call(s.associate.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.second.uid,
      role: "assisting",
    })
    expect(associateMark.status).toBe(404)
    expect(associateMark.body).toEqual({ error: { code: "not_found" } })

    const outsider = await call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", { matterId: s.matterId })
    expect(outsider.status).toBe(404)
    expect(JSON.stringify(outsider.body)).not.toContain(s.matterId)
  })

  it("reassign and unmark write an immutable trail, and replay hides content after revocation", async () => {
    const s = await seed()
    await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    const reassigned = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/reassignAssociate", {
      matterId: s.matterId,
      fromAdvocateId: s.associate.uid,
      toAdvocateId: s.partner.uid,
      role: "assisting",
    })
    expect(reassigned.status).toBe(200)
    expect(reassigned.body).toMatchObject({ advocateId: s.partner.uid, initials: "PP", role: "assisting" })

    const key = randomUUID()
    const exported = await call(
      s.partner.token,
      s.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key
    )
    expect(exported.status).toBe(200)
    expect((exported.body as { bytesBase64: string }).bytesBase64.length).toBeGreaterThan(20)

    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.partner.uid}`).delete()
    const replay = await call(
      s.partner.token,
      s.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key
    )
    expect(replay.status).toBe(404)
    expect(replay.body).toEqual({ error: { code: "not_found" } })
    expect(JSON.stringify(replay.body)).not.toContain("bytesBase64")

    const s2 = await seed()
    await call(s2.partner.token, s2.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s2.matterId,
      advocateId: s2.associate.uid,
      role: "lead",
    })
    const key2 = randomUUID()
    const first = await call(
      s2.partner.token,
      s2.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key2
    )
    expect(first.status).toBe(200)
    const dropped = await tokenAfterClearanceDrop(s2.partner.uid, s2.partner.email, {
      firmId: s2.firmId,
      role: "partner",
      clearanceLevel: "internal",
    })
    const replayDrop = await call(
      dropped,
      s2.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key2
    )
    expect(replayDrop.status).toBe(404)
    expect(replayDrop.body).toEqual({ error: { code: "not_found" } })

    const s3 = await seed()
    await call(s3.partner.token, s3.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s3.matterId,
      advocateId: s3.associate.uid,
      role: "lead",
    })
    const key3 = randomUUID()
    const beforeUpgrade = await call(
      s3.associate.token,
      s3.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key3
    )
    expect(beforeUpgrade.status).toBe(200)
    expect((beforeUpgrade.body as { matterIds: string[] }).matterIds).toEqual([s3.matterId])
    await adminDb().collection("matters").doc(s3.matterId).update({ classification: "privileged" })
    const replayUpgrade = await call(
      s3.associate.token,
      s3.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "court" },
      key3
    )
    expect(replayUpgrade.status).toBe(404)
    expect(replayUpgrade.body).toEqual({ error: { code: "not_found" } })
    expect(JSON.stringify(replayUpgrade.body)).not.toContain(s3.matterId)
    expect(JSON.stringify(replayUpgrade.body)).not.toContain("bytesBase64")
    expect(JSON.stringify(replayUpgrade.body)).not.toContain("privileged")

    const unmarked = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/unmarkAssociate", {
      matterId: s.matterId,
      advocateId: s.partner.uid,
    })
    expect(unmarked.status).toBe(404)
  })

  it("denies a mark when membership active is the string true, and folds a raised matter label", async () => {
    const s = await seed()
    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).update({ active: "true" })
    const denied = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    expect(denied.status).toBe(404)
    expect(denied.body).toEqual({ error: { code: "not_found" } })

    await adminDb().collection("matter_members").doc(`${s.matterId}_${s.associate.uid}`).set({
      firmId: s.firmId,
      matterId: s.matterId,
      userId: s.associate.uid,
    })
    const marked = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    expect(marked.status).toBe(200)
    await adminDb().collection("matters").doc(s.matterId).update({ classification: "privileged" })
    const view = await call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(view.status).toBe(200)
    expect((view.body as { matterIds: string[] }).matterIds).toEqual([])
    const partnerView = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect((partnerView.body as { lines: Array<{ classification: string }> }).lines[0]?.classification).toBe(
      "privileged"
    )

    const quietId = uniq("l22-quiet")
    await adminDb().collection("matters").doc(quietId).set({
      firmId: s.firmId,
      title: "Quiet matter",
      classification: "confidential",
      status: "live",
    })
    await adminDb().collection("matter_members").doc(`${quietId}_${s.partner.uid}`).set({
      firmId: s.firmId,
      matterId: quietId,
      userId: s.partner.uid,
    })
    await adminDb().collection("matter_members").doc(`${quietId}_${s.associate.uid}`).set({
      firmId: s.firmId,
      matterId: quietId,
      userId: s.associate.uid,
    })
    const quietMark = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: quietId,
      advocateId: s.associate.uid,
      role: "watching",
    })
    expect(quietMark.status).toBe(200)
    await adminDb().collection("matters").doc(quietId).update({ classification: "privileged" })
    const quietView = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-09",
      to: "2026-07-09",
    })
    expect(quietView.status).toBe(200)
    const quietLine = (quietView.body as { unmarked: Array<{ matterId: string; classification: string }> }).unmarked.find(
      (line) => line.matterId === quietId
    )
    expect(quietLine?.classification).toBe("privileged")
  })

  it("keeps the stricter stored mark label on the sheet and in history", async () => {
    const s = await seed()
    const marked = await call(s.partner.token, s.firmId, "POST", "/api/d6/roster/markAssociate", {
      matterId: s.matterId,
      advocateId: s.associate.uid,
      role: "lead",
    })
    expect(marked.status).toBe(200)
    const markId = `${s.firmId}__${s.matterId}__${s.associate.uid}`
    await adminDb().collection("associate_roster_marks").doc(markId).update({ classification: "privileged" })
    const changeId = (marked.body as { changeId: string }).changeId
    await adminDb().collection("associate_roster_changes").doc(changeId).update({ classification: "privileged" })

    const partnerView = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(partnerView.status).toBe(200)
    expect((partnerView.body as { lines: Array<{ classification: string }> }).lines[0]?.classification).toBe(
      "privileged"
    )

    const associateView = await call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(associateView.status).toBe(200)
    expect((associateView.body as { matterIds: string[] }).matterIds).toEqual([])

    const history = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", { matterId: s.matterId })
    expect(history.status).toBe(200)
    expect((history.body as { items: Array<{ classification: string }> }).items[0]?.classification).toBe("privileged")

    const associateHistory = await call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", { matterId: s.matterId })
    expect(associateHistory.status).toBe(200)
    expect((associateHistory.body as { items: unknown[] }).items).toEqual([])
  })

  it("replay returns 404 with no matterId after a partner is demoted or membership is inactive", async () => {
    const s = await seed()
    const key = randomUUID()
    const marked = await call(
      s.partner.token,
      s.firmId,
      "POST",
      "/api/d6/roster/markAssociate",
      { matterId: s.matterId, advocateId: s.associate.uid, role: "lead" },
      key
    )
    expect(marked.status).toBe(200)
    expect((marked.body as { matterId: string }).matterId).toBe(s.matterId)

    await adminDb().collection("users").doc(s.partner.uid).update({ role: "associate" })
    await adminAuth().setCustomUserClaims(s.partner.uid, {
      firmId: s.firmId,
      role: "associate",
      clearanceLevel: "privileged-restricted",
    })
    const demoted = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: s.partner.email, password: "emulator-pass-123", returnSecureToken: true }),
      }
    )
    const demotedToken = ((await demoted.json()) as { idToken: string }).idToken
    const replayDemoted = await call(
      demotedToken,
      s.firmId,
      "POST",
      "/api/d6/roster/markAssociate",
      { matterId: s.matterId, advocateId: s.associate.uid, role: "lead" },
      key
    )
    expect(replayDemoted.status).toBe(404)
    expect(replayDemoted.body).toEqual({ error: { code: "not_found" } })
    expect(JSON.stringify(replayDemoted.body)).not.toContain(s.matterId)

    const s2 = await seed()
    const key2 = randomUUID()
    const marked2 = await call(
      s2.partner.token,
      s2.firmId,
      "POST",
      "/api/d6/roster/markAssociate",
      { matterId: s2.matterId, advocateId: s2.associate.uid, role: "lead" },
      key2
    )
    expect(marked2.status).toBe(200)
    await adminDb().collection("matter_members").doc(`${s2.matterId}_${s2.partner.uid}`).update({ active: false })
    const replayInactive = await call(
      s2.partner.token,
      s2.firmId,
      "POST",
      "/api/d6/roster/markAssociate",
      { matterId: s2.matterId, advocateId: s2.associate.uid, role: "lead" },
      key2
    )
    expect(replayInactive.status).toBe(404)
    expect(replayInactive.body).toEqual({ error: { code: "not_found" } })
    expect(JSON.stringify(replayInactive.body)).not.toContain(s2.matterId)
  })

  it("truncated follows only rows the caller can see", async () => {
    const s = await seed()
    const hiddenMarks = adminDb().batch()
    const hiddenChanges = adminDb().batch()
    for (let i = 0; i < 401; i += 1) {
      const advocateId = `hid-adv-${i}`
      hiddenMarks.set(adminDb().collection("associate_roster_marks").doc(`${s.firmId}__${s.hiddenId}__${advocateId}`), {
        firmId: s.firmId,
        matterId: s.hiddenId,
        advocateId,
        initials: "HH",
        role: "lead",
        status: "active",
        classification: "privileged",
      })
    }
    for (let i = 0; i < 201; i += 1) {
      hiddenChanges.set(adminDb().collection("associate_roster_changes").doc(`hid-chg-${s.firmId}-${i}`), {
        firmId: s.firmId,
        matterId: s.hiddenId,
        advocateId: "hid-adv-0",
        initials: "HH",
        role: "lead",
        kind: "mark",
        status: "recorded",
        classification: "privileged",
      })
    }
    await hiddenMarks.commit()
    await hiddenChanges.commit()
    for (let start = 0; start < 501; start += 250) {
      const hiddenAppearances = adminDb().batch()
      for (let i = start; i < Math.min(start + 250, 501); i += 1) {
        hiddenAppearances.set(adminDb().collection("court_appearances").doc(`hid-app-${s.firmId}-${i}`), {
          firmId: s.firmId,
          matterId: s.hiddenId,
          court: "City Courts",
          courtKey: "city-courts",
          scheduledAt: Timestamp.fromDate(new Date("2026-07-07T04:30:00.000Z")),
          dayKey: "2026-07-07",
          briefHolderId: s.partner.uid,
          classification: "privileged",
        })
      }
      await hiddenAppearances.commit()
    }

    const hiddenSheet = await call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(hiddenSheet.status).toBe(200)
    expect((hiddenSheet.body as { matterIds: string[] }).matterIds).toEqual([])
    expect((hiddenSheet.body as { truncated: boolean }).truncated).toBe(false)

    const hiddenHistory = await call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", {})
    expect(hiddenHistory.status).toBe(200)
    expect((hiddenHistory.body as { items: unknown[] }).items).toEqual([])
    expect((hiddenHistory.body as { truncated: boolean }).truncated).toBe(false)

    const hiddenExport = await call(s.outsider.token, s.firmId, "POST", "/api/d6/roster/exportRosterSheet", {
      from: "2026-07-07",
      to: "2026-07-07",
      format: "pdf",
      groupBy: "court",
    })
    expect(hiddenExport.status).toBe(200)
    expect((hiddenExport.body as { matterIds: string[] }).matterIds).toEqual([])
    expect((hiddenExport.body as { truncated: boolean }).truncated).toBe(false)

    const visibleMarks = adminDb().batch()
    for (let i = 0; i < 401; i += 1) {
      const advocateId = `vis-adv-${i}`
      visibleMarks.set(adminDb().collection("associate_roster_marks").doc(`${s.firmId}__${s.matterId}__${advocateId}`), {
        firmId: s.firmId,
        matterId: s.matterId,
        advocateId,
        initials: "VV",
        role: "lead",
        status: "active",
        classification: "confidential",
      })
    }
    await visibleMarks.commit()
    const visibleSheet = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(visibleSheet.status).toBe(200)
    expect((visibleSheet.body as { truncated: boolean }).truncated).toBe(true)

    const visibleChanges = adminDb().batch()
    for (let i = 0; i < 201; i += 1) {
      visibleChanges.set(adminDb().collection("associate_roster_changes").doc(`vis-chg-${s.firmId}-${i}`), {
        firmId: s.firmId,
        matterId: s.matterId,
        advocateId: s.associate.uid,
        initials: "SS",
        role: "lead",
        kind: "mark",
        status: "recorded",
        classification: "confidential",
      })
    }
    await visibleChanges.commit()
    const visibleHistory = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", { matterId: s.matterId })
    expect(visibleHistory.status).toBe(200)
    expect((visibleHistory.body as { items: unknown[] }).items).toHaveLength(200)
    expect((visibleHistory.body as { truncated: boolean }).truncated).toBe(true)
  })

  it("hidden rows do not change the outsider read count or the response", async () => {
    const s = await seed()
    const sheetQuery = { from: "2026-07-07", to: "2026-07-07" }
    const beforeSheet = await countReads(() => call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", sheetQuery))
    const beforeHistory = await countReads(() => call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", {}))
    const beforeMember = await countReads(() => call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", sheetQuery))
    expect(beforeSheet.result.status).toBe(200)
    expect((beforeSheet.result.body as { matterIds: string[] }).matterIds).toEqual([])
    expect(beforeMember.result.status).toBe(200)

    for (let start = 0; start < 2100; start += 400) {
      const batch = adminDb().batch()
      for (let i = start; i < Math.min(start + 400, 2100); i += 1) {
        batch.set(adminDb().collection("associate_roster_marks").doc(`${s.firmId}__${s.hiddenId}__hid-${i}`), {
          firmId: s.firmId,
          matterId: s.hiddenId,
          advocateId: `hid-${i}`,
          initials: "HH",
          role: "lead",
          status: "active",
          classification: "privileged",
        })
        batch.set(adminDb().collection("associate_roster_changes").doc(`hid-r3-${s.firmId}-${i}`), {
          firmId: s.firmId,
          matterId: s.hiddenId,
          advocateId: `hid-${i}`,
          initials: "HH",
          role: "lead",
          kind: "mark",
          status: "recorded",
          classification: "privileged",
        })
        batch.set(adminDb().collection("court_appearances").doc(`hid-r3-app-${s.firmId}-${i}`), {
          firmId: s.firmId,
          matterId: s.hiddenId,
          court: "City Courts",
          courtKey: "city-courts",
          scheduledAt: Timestamp.fromDate(new Date("2026-07-07T04:30:00.000Z")),
          dayKey: "2026-07-07",
          briefHolderId: s.partner.uid,
          classification: "privileged",
        })
      }
      await batch.commit()
    }

    const afterSheet = await countReads(() => call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", sheetQuery))
    const afterHistory = await countReads(() => call(s.outsider.token, s.firmId, "GET", "/api/d6/roster/getRosterHistory", {}))
    const afterMember = await countReads(() => call(s.associate.token, s.firmId, "GET", "/api/d6/roster/getRosterByCourt", sheetQuery))
    expect(afterSheet.reads.total).toBe(beforeSheet.reads.total)
    expect(afterHistory.reads.total).toBe(beforeHistory.reads.total)
    expect(afterMember.reads.total).toBe(beforeMember.reads.total)
    expect(afterSheet.result.body).toEqual(beforeSheet.result.body)
    expect(afterHistory.result.body).toEqual(beforeHistory.result.body)
    expect(afterMember.result.body).toEqual(beforeMember.result.body)
  })

  it("a 401 by 501 sheet serializes and the export stores its idempotency record", async () => {
    const s = await seed()
    for (let start = 0; start < 401; start += 400) {
      const batch = adminDb().batch()
      for (let i = start; i < Math.min(start + 400, 401); i += 1) {
        batch.set(adminDb().collection("associate_roster_marks").doc(`${s.firmId}__${s.matterId}__scale-${i}`), {
          firmId: s.firmId,
          matterId: s.matterId,
          advocateId: `scale-${i}`,
          initials: "SC",
          role: "lead",
          status: "active",
          classification: "confidential",
        })
      }
      await batch.commit()
    }
    for (let start = 0; start < 501; start += 250) {
      const batch = adminDb().batch()
      for (let i = start; i < Math.min(start + 250, 501); i += 1) {
        batch.set(adminDb().collection("court_appearances").doc(`scale-app-${s.firmId}-${i}`), {
          firmId: s.firmId,
          matterId: s.matterId,
          court: "City Courts",
          courtKey: "city-courts",
          scheduledAt: Timestamp.fromDate(new Date("2026-07-07T04:30:00.000Z")),
          dayKey: "2026-07-07",
          briefHolderId: s.partner.uid,
          classification: "internal",
        })
      }
      await batch.commit()
    }
    const sheet = await call(s.partner.token, s.firmId, "GET", "/api/d6/roster/getRosterByAssociate", {
      from: "2026-07-07",
      to: "2026-07-07",
    })
    expect(sheet.status).toBe(200)
    const encoded = JSON.stringify(sheet.body)
    expect(encoded.length).toBeGreaterThan(1000)
    const body = sheet.body as { advocates: unknown[]; lines: unknown[]; groups: Array<{ lineIndexes: number[] }> }
    expect(body.advocates.length).toBeGreaterThan(1)
    expect(body.lines.length).toBeGreaterThan(1)
    expect(body.groups.every((group) => Array.isArray(group.lineIndexes))).toBe(true)

    const key = randomUUID()
    const exported = await call(
      s.partner.token,
      s.firmId,
      "POST",
      "/api/d6/roster/exportRosterSheet",
      { from: "2026-07-07", to: "2026-07-07", format: "pdf", groupBy: "associate" },
      key
    )
    expect(exported.status, JSON.stringify(exported.body).slice(0, 400)).toBe(200)
    const record = await adminDb().collection("idempotency_keys").doc(idempotencyDocId(s.firmId, key)).get()
    expect(record.exists).toBe(true)
    expect(record.get("status")).toBe("done")
  })
})
