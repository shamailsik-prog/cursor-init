/**
 * Synthetic partner, firm, matter and membership for the court-presence browser test.
 * Prints shell exports. Refuses anything that is not a local demo emulator.
 */
import { randomUUID } from "node:crypto"
import { initializeApp, getApps } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { requireE2eSeedTarget } from "./lib/e2eSeedGuard.mjs"

const projectId = requireE2eSeedTarget()
const app = getApps()[0] ?? initializeApp({ projectId })
const auth = getAuth(app)
const db = getFirestore(app)

const email = `e2e-${randomUUID().slice(0, 8)}@example.test`
const password = `emu-${randomUUID().slice(0, 12)}`
const firmId = "firmA"
const matterId = `matter-${randomUUID().slice(0, 8)}`
const role = "partner"
const clearanceLevel = "privileged-restricted"

const user = await auth.createUser({ email, password })
await auth.setCustomUserClaims(user.uid, { firmId, role, clearanceLevel })
await db.collection("users").doc(user.uid).set({
  firmId,
  role,
  clearanceLevel,
  mfaEnabled: false,
  active: true,
  initials: "SS",
  createdAt: FieldValue.serverTimestamp(),
})
await db.collection("firms").doc(firmId).set({
  id: firmId,
  name: "E2E firm",
  mfaEnforcedRoles: [],
  rateLimits: { general: 5000 },
})
await db.collection("matters").doc(matterId).set({
  firmId,
  classification: "internal",
  title: "Synthetic presence matter",
  stage: "pre_filing",
  status: "open",
  createdAt: FieldValue.serverTimestamp(),
})
await db.collection("matter_members").doc(`${matterId}_${user.uid}`).set({
  firmId,
  matterId,
  userId: user.uid,
  classification: "internal",
})

process.stdout.write(`export E2E_CONSOLE_EMAIL='${email}'\n`)
process.stdout.write(`export E2E_CONSOLE_PASSWORD='${password}'\n`)
process.stdout.write(`export E2E_MATTER_ID='${matterId}'\n`)
