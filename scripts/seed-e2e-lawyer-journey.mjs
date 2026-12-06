/**
 * Synthetic firm and partner for the lawyer-journey Playwright suite.
 * Prints shell exports. No provider keys. Auth mode is whatever the caller set
 * (the suite sets firebase). Never writes insecure-dev.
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

const email = `lawyer-${randomUUID().slice(0, 8)}@example.test`
const password = `emu-${randomUUID().slice(0, 12)}`
const email2 = `lawyer2-${randomUUID().slice(0, 8)}@example.test`
const password2 = `emu-${randomUUID().slice(0, 12)}`
const firmId = `lj${randomUUID().replaceAll("-", "").slice(0, 12)}`

async function seedPartner(address, secret) {
  const user = await auth.createUser({ email: address, password: secret })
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
  return user.uid
}

const uid = await seedPartner(email, password)
const uid2 = await seedPartner(email2, password2)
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
process.stdout.write(`export E2E_LAWYER_UID='${uid}'\n`)
process.stdout.write(`export E2E_LAWYER_2_EMAIL='${email2}'\n`)
process.stdout.write(`export E2E_LAWYER_2_PASSWORD='${password2}'\n`)
process.stdout.write(`export E2E_LAWYER_2_UID='${uid2}'\n`)
