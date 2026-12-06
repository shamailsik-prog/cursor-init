/**
 * Synthetic firm and partner for the lawyer-journey Playwright suite.
 * Prints shell exports. No provider keys. Auth mode is whatever the caller set
 * (the suite sets firebase). Never writes insecure-dev.
 */
import { randomUUID } from "node:crypto"
import { initializeApp, getApps } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore } from "firebase-admin/firestore"

const projectId = process.env.GCLOUD_PROJECT ?? process.env.FIREBASE_PROJECT_ID ?? "demo-sikander"
const app = getApps()[0] ?? initializeApp({ projectId })
const auth = getAuth(app)
const db = getFirestore(app)

const email = `lawyer-${randomUUID().slice(0, 8)}@example.test`
const password = `emu-${randomUUID().slice(0, 12)}`
const firmId = `lj${randomUUID().replaceAll("-", "").slice(0, 12)}`

const user = await auth.createUser({ email, password })
await auth.setCustomUserClaims(user.uid, {
  firmId,
  role: "partner",
  clearanceLevel: "privileged-restricted",
})
await db.collection("users").doc(user.uid).set({
  firmId,
  role: "partner",
  clearanceLevel: "privileged-restricted",
  mfaEnabled: false,
  active: true,
  createdAt: FieldValue.serverTimestamp(),
})
await db.collection("firms").doc(firmId).set({
  name: "Synthetic lawyer journey firm",
  plan: "internal",
  dataResidency: "PK",
  mfaEnforcedRoles: [],
  clientPrefix: "SYN",
  matterPrefix: "MAT",
  rateLimits: { general: 1000 },
})

process.stdout.write(`export E2E_LAWYER_EMAIL='${email}'\n`)
process.stdout.write(`export E2E_LAWYER_PASSWORD='${password}'\n`)
process.stdout.write(`export E2E_LAWYER_FIRM='${firmId}'\n`)
process.stdout.write(`export E2E_LAWYER_UID='${user.uid}'\n`)
