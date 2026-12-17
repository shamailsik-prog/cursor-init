import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it, vi } from "vitest"
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore"

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

let testEnv: RulesTestEnvironment
const RULES = readFileSync("firestore.rules", "utf8")
const FIRM = "d6-firm"
const OTHER = "d6-firm-b"
const MATTER = "d6-matter"
const MATTER_B = "d6-matter-b"
const MATTER_C = "d6-matter-c"
const MATTER_GAP = "d6-matter-gap"
const MATTER_SEALED = "d6-matter-sealed"
const MATTER_TOMB = "d6-matter-tomb"

type Caller = { uid: string; claims: Record<string, unknown> }
const caller = (uid: string, firmId: string, role: string): Caller => ({
  uid,
  claims: { firmId, role, clearanceLevel: "privileged-restricted" },
})

const PARTNER = caller("d6-partner", FIRM, "partner")
const LOW = {
  uid: "d6-low",
  claims: { firmId: FIRM, role: "partner", clearanceLevel: "internal" },
}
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
    await setDoc(doc(db, "matters", MATTER_B), { firmId: FIRM, classification: "internal", status: "open" })
    await setDoc(doc(db, "matters", MATTER_C), { firmId: FIRM, classification: "internal", status: "open" })
    await setDoc(doc(db, "matters", MATTER_GAP), { firmId: FIRM, classification: "internal", status: "open" })
    await setDoc(doc(db, "matters", MATTER_SEALED), { firmId: FIRM, classification: "privileged-restricted", status: "open" })
    await setDoc(doc(db, "matters", MATTER_TOMB), { firmId: FIRM, classification: "internal", status: "open" })
    await setDoc(doc(db, "matter_tombstones", MATTER_TOMB), { firmId: FIRM, matterId: MATTER_TOMB, classification: "internal" })
    for (const matterId of [MATTER, MATTER_B, MATTER_C, MATTER_SEALED, MATTER_TOMB]) {
      await setDoc(doc(db, "matter_members", `${matterId}_${PARTNER.uid}`), { firmId: FIRM, matterId, userId: PARTNER.uid })
    }
    await setDoc(doc(db, "matter_members", `${MATTER}_${INTERN.uid}`), { firmId: FIRM, matterId: MATTER, userId: INTERN.uid })
    await setDoc(doc(db, "matter_members", `${MATTER}_${LOW.uid}`), { firmId: FIRM, matterId: MATTER, userId: LOW.uid })
    await setDoc(doc(db, "matter_members", `${MATTER_SEALED}_${LOW.uid}`), { firmId: FIRM, matterId: MATTER_SEALED, userId: LOW.uid })
    const linked = (matterId: string, ids: string[]) => ({ firmId: FIRM, matterId, casesAttended: ids, classification: "internal" })
    await setDoc(doc(db, "court_visits", "visit-both"), linked(MATTER, [MATTER, MATTER_B]))
    await setDoc(doc(db, "court_attendance_logs", "log-both"), linked(MATTER, [MATTER, MATTER_B]))
    await setDoc(doc(db, "court_visits", "visit-gap"), linked(MATTER, [MATTER, MATTER_GAP]))
    await setDoc(doc(db, "court_attendance_logs", "log-gap"), linked(MATTER, [MATTER, MATTER_GAP]))
    await setDoc(doc(db, "court_visits", "visit-long"), linked(MATTER, [MATTER, MATTER_B, MATTER_C]))
    await setDoc(doc(db, "court_visits", "visit-sealed"), linked(MATTER, [MATTER, MATTER_SEALED]))
    await setDoc(doc(db, "court_visits", "visit-tomb"), linked(MATTER, [MATTER, MATTER_TOMB]))
    await setDoc(doc(db, "court_visits", "visit-null-gap"), { firmId: FIRM, matterId: null, casesAttended: [MATTER_GAP], classification: "internal" })
    await setDoc(doc(db, "court_visits", "visit-cases-string"), { firmId: FIRM, matterId: MATTER, casesAttended: "not-a-list", classification: "internal" })
    await setDoc(doc(db, "court_attendance_logs", "log-cases-string"), { firmId: FIRM, matterId: MATTER, casesAttended: "not-a-list", classification: "internal" })
    await setDoc(doc(db, "court_visits", "visit-matters-map"), { firmId: FIRM, matterId: MATTER, matterIds: { leaked: MATTER_GAP }, classification: "internal" })
    await setDoc(doc(db, "court_attendance_logs", "log-matters-string"), { firmId: FIRM, matterId: MATTER, matterIds: "not-a-list", classification: "internal" })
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

  it("allows a visit and a log only when every linked matter is readable", async () => {
    const partner = await as(PARTNER)
    await assertSucceeds(getDoc(doc(partner, "court_visits", "visit-both")))
    await assertSucceeds(getDoc(doc(partner, "court_attendance_logs", "log-both")))
    await assertSucceeds(getDoc(doc(partner, "court_visits", "visit-sealed")))
    await assertFails(getDoc(doc(partner, "court_visits", "visit-gap")))
    await assertFails(getDoc(doc(partner, "court_attendance_logs", "log-gap")))
    await assertFails(getDoc(doc(partner, "court_visits", "visit-long")))
    await assertFails(getDoc(doc(partner, "court_visits", "visit-tomb")))
    await assertFails(getDoc(doc(partner, "court_visits", "visit-null-gap")))
    const low = await as(LOW)
    await assertFails(getDoc(doc(low, "court_visits", "visit-sealed")))
    await assertSucceeds(getDoc(doc(low, "court_visits", "visit")))
  })

  it("LOW-12: a present casesAttended or matterIds that is not a list fails closed", async () => {
    const partner = await as(PARTNER)
    await assertFails(getDoc(doc(partner, "court_visits", "visit-cases-string")))
    await assertFails(getDoc(doc(partner, "court_attendance_logs", "log-cases-string")))
    await assertFails(getDoc(doc(partner, "court_visits", "visit-matters-map")))
    await assertFails(getDoc(doc(partner, "court_attendance_logs", "log-matters-string")))
    await assertSucceeds(getDoc(doc(partner, "court_visits", "visit")))
  })
})
