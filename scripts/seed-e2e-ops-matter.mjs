/**
 * Synthetic Firebase Auth + Firestore user, then a matter opened through the
 * Cloud Functions emulator (setFirmNumbering, registerClient, runConflictCheck,
 * openMatter). Prints shell exports for the /ops Playwright spec.
 *
 * Run inside `firebase emulators:exec --only auth,firestore,functions`.
 * Writes no secrets except the emulator password on stdout, as a quoted export
 * the caller evals. Status lines go to stderr and do not include the password
 * or the ID token.
 */
import { randomUUID } from "node:crypto"
import { initializeApp, getApps } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore } from "firebase-admin/firestore"

const projectId = process.env.GCLOUD_PROJECT ?? process.env.FIREBASE_PROJECT_ID ?? "demo-sikander"
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST
const functionsHost = (process.env.FIREBASE_FUNCTIONS_EMULATOR_HOST ?? "127.0.0.1:15001").replace(
  /^https?:\/\//,
  ""
)
if (!authHost) {
  throw new Error("FIREBASE_AUTH_EMULATOR_HOST is required")
}
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("FIRESTORE_EMULATOR_HOST is required")
}

const app = getApps()[0] ?? initializeApp({ projectId })
const auth = getAuth(app)
const db = getFirestore(app)

const email = `e2e-ops-${randomUUID().slice(0, 8)}@example.test`
const password = `emu-${randomUUID().slice(0, 12)}`
// Not firmA. The console must take the firm from the verified claim.
const firmId = "e2eops"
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
  createdAt: FieldValue.serverTimestamp(),
})
await db.collection("firms").doc(firmId).set({
  id: firmId,
  name: "E2E ops firm",
  mfaEnforcedRoles: [],
})

const signIn = await fetch(
  `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
  {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  }
)
if (!signIn.ok) {
  throw new Error(`emulator sign-in failed: ${signIn.status}`)
}
const { idToken } = await signIn.json()
if (typeof idToken !== "string" || idToken === "") {
  throw new Error("emulator sign-in returned no id token")
}

const apiBase = `http://${functionsHost}/${projectId}/asia-south1/api`

async function callFunction(path, body) {
  const res = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
      "x-firm-id": firmId,
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const code = parsed && parsed.error && parsed.error.code ? parsed.error.code : "unknown"
    throw new Error(`${path} failed: ${res.status} ${code}`)
  }
  return parsed
}

await callFunction("/api/d1/client/setFirmNumbering", { clientPrefix: "SKD", matterPrefix: "OPS" })

const phone = `0301${String(1000000 + Math.floor(Math.random() * 8000000)).padStart(7, "0")}`
const client = await callFunction("/api/d1/client/registerClient", {
  name: "E2E Client Zarvani",
  type: "individual",
  primaryMobile: phone,
  classification: "internal",
})
if (!client || typeof client.clientId !== "string") {
  throw new Error("registerClient returned no clientId")
}

const check = await callFunction("/api/d1/conflict/runConflictCheck", {
  client: { clientId: client.clientId },
  opposingParties: [{ name: "E2E Opponent Qalbani" }],
})
if (!check || typeof check.checkId !== "string" || check.result !== "CLEAR") {
  throw new Error(`runConflictCheck did not clear (result=${check && check.result})`)
}

const opened = await callFunction("/api/d1/matter/openMatter", {
  conflictCheckId: check.checkId,
  title: "E2E ops engagement",
  classification: "internal",
})
if (!opened || typeof opened.matterId !== "string") {
  throw new Error("openMatter returned no matterId")
}

const emailB = `e2e-ops-b-${randomUUID().slice(0, 8)}@example.test`
const passwordB = `emu-${randomUUID().slice(0, 12)}`
// A different firm from A. A same-firm partner hides a stale bearer and a
// stale firm header, because both sessions would send the same X-Firm-Id.
const firmIdB = "e2eopb"
const userB = await auth.createUser({ email: emailB, password: passwordB })
await auth.setCustomUserClaims(userB.uid, { firmId: firmIdB, role, clearanceLevel })
await db.collection("users").doc(userB.uid).set({
  firmId: firmIdB,
  role,
  clearanceLevel,
  mfaEnabled: false,
  active: true,
  createdAt: FieldValue.serverTimestamp(),
})
await db.collection("firms").doc(firmIdB).set({
  id: firmIdB,
  name: "E2E ops firm B",
  mfaEnforcedRoles: [],
})

const emailC = `e2e-ops-c-${randomUUID().slice(0, 8)}@example.test`
const passwordC = `emu-${randomUUID().slice(0, 12)}`
const userC = await auth.createUser({ email: emailC, password: passwordC })
await auth.setCustomUserClaims(userC.uid, { firmId, role, clearanceLevel })
await db.collection("users").doc(userC.uid).set({
  firmId,
  role,
  clearanceLevel,
  mfaEnabled: false,
  active: true,
  createdAt: FieldValue.serverTimestamp(),
})

process.stderr.write(`seeded ops matter ${opened.matterId} for firm ${firmId}\n`)
process.stdout.write(`export E2E_CONSOLE_EMAIL='${email}'\n`)
process.stdout.write(`export E2E_CONSOLE_PASSWORD='${password}'\n`)
process.stdout.write(`export E2E_OPS_MATTER_ID='${opened.matterId}'\n`)
process.stdout.write(`export E2E_OPS_UID='${user.uid}'\n`)
process.stdout.write(`export E2E_OPS_FIRM_ID='${firmId}'\n`)
process.stdout.write(`export E2E_OPS_EMAIL_B='${emailB}'\n`)
process.stdout.write(`export E2E_OPS_PASSWORD_B='${passwordB}'\n`)
process.stdout.write(`export E2E_OPS_UID_B='${userB.uid}'\n`)
process.stdout.write(`export E2E_OPS_FIRM_ID_B='${firmIdB}'\n`)
process.stdout.write(`export E2E_OPS_EMAIL_C='${emailC}'\n`)
process.stdout.write(`export E2E_OPS_PASSWORD_C='${passwordC}'\n`)
process.stdout.write(`export E2E_OPS_UID_C='${userC.uid}'\n`)
