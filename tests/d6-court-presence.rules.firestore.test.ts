import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore"

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "d6-firm"
const OTHER = "d6-firm-b"
const MATTER = "d6-matter"

type Caller = { uid: string; claims: Record<string, unknown> }
const caller = (uid: string, firmId: string, role: string): Caller => ({
  uid,
  claims: { firmId, role, clearanceLevel: "privileged-restricted" },
})

const PARTNER = caller("d6-partner", FIRM, "partner")
const INTERN = caller("d6-intern", FIRM, "intern")
const CLIENT = caller("d6-client", FIRM, "client")
const OUTSIDER = caller("d6-outsider", FIRM, "partner")
const OTHER_FIRM = caller("d6-other", OTHER, "partner")

async function as(c: Caller) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", c.uid), { ...c.claims, active: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(c.uid, { ...c.claims, firebase }).firestore()
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "sikander-d6-presence",
    firestore: { rules: RULES },
  })
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "matters", MATTER), { firmId: FIRM, classification: "internal", status: "open" })
    await setDoc(doc(db, "matter_members", `${MATTER}_${PARTNER.uid}`), { firmId: FIRM, matterId: MATTER, userId: PARTNER.uid })
    await setDoc(doc(db, "matter_members", `${MATTER}_${INTERN.uid}`), { firmId: FIRM, matterId: MATTER, userId: INTERN.uid })
    await setDoc(doc(db, "court_geofences", "fence"), { firmId: FIRM, classification: "internal", courtKey: "city-courts" })
    await setDoc(doc(db, "court_appearances", "app"), { firmId: FIRM, matterId: MATTER, classification: "internal" })
    await setDoc(doc(db, "court_attendance_logs", "log"), {
      firmId: FIRM,
      matterId: MATTER,
      classification: "internal",
      immutable: true,
    })
    await setDoc(doc(db, "court_attendance_logs", "firm-log"), { firmId: FIRM, matterId: null, classification: "internal" })
    await setDoc(doc(db, "court_visits", "visit"), { firmId: FIRM, matterId: null, classification: "internal" })
    await setDoc(doc(db, "court_presence_events", "event"), {
      firmId: FIRM,
      classification: "internal",
      type: "court.checkin",
      transmit: "none",
    })
    await setDoc(doc(db, "court_attendance_locations", "loc"), { firmId: FIRM, lat: 24.8, lng: 67, classification: "internal" })
    await setDoc(doc(db, "court_open_visits", "open"), { firmId: FIRM, classification: "internal" })
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

describe("court presence rules", () => {
  it("lets a matter member read an appearance and refuses another firm", async () => {
    const partner = await as(PARTNER)
    const other = await as(OTHER_FIRM)
    await assertSucceeds(getDoc(doc(partner, "court_appearances", "app")))
    await assertFails(getDoc(doc(other, "court_appearances", "app")))
    const outsider = await as(OUTSIDER)
    await assertFails(getDoc(doc(outsider, "court_appearances", "app")))
    const intern = await as(INTERN)
    await assertSucceeds(getDoc(doc(intern, "court_appearances", "app")))
    const client = await as(CLIENT)
    await assertFails(getDoc(doc(client, "court_appearances", "app")))
  })

  it("refuses client writes on the attendance log and keeps location server-only", async () => {
    const partner = await as(PARTNER)
    const log = doc(partner, "court_attendance_logs", "log")
    await assertSucceeds(getDoc(log))
    await assertFails(updateDoc(log, { note: "changed" }))
    await assertFails(deleteDoc(log))
    await assertFails(setDoc(doc(partner, "court_attendance_logs", "new-log"), { firmId: FIRM, matterId: null, classification: "internal" }))
    await assertSucceeds(getDoc(doc(partner, "court_attendance_logs", "firm-log")))
    await assertSucceeds(getDoc(doc(partner, "court_visits", "visit")))
    await assertSucceeds(getDoc(doc(partner, "court_geofences", "fence")))
    await assertFails(updateDoc(doc(partner, "court_geofences", "fence"), { radiusMeters: 10 }))
    await assertSucceeds(getDoc(doc(partner, "court_presence_events", "event")))
    await assertFails(getDoc(doc(partner, "court_attendance_locations", "loc")))
    await assertFails(getDoc(doc(partner, "court_open_visits", "open")))
    const client = await as(CLIENT)
    await assertFails(getDoc(doc(client, "court_attendance_logs", "firm-log")))
  })
})
