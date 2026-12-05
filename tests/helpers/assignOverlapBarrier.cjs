"use strict"

// Loaded with node --require by the two-server harness only. The workflow
// service never imports this file. It refuses to arm outside the emulator.

const HOOK = Symbol.for("sikander.workflowAssignBarrier")

function refused() {
  return new Error("assign overlap barrier refused")
}

function emulatorAllowed() {
  return process.env.NODE_ENV !== "production" && String(process.env.FIRESTORE_EMULATOR_HOST || "").trim() !== ""
}

async function waitForTrackedAssign(documentId) {
  if (!emulatorAllowed()) throw refused()
  const raceOnly =
    process.env.SIKANDER_WORKFLOW_RACE_BARRIER === "1" && process.env.SIKANDER_WORKFLOW_ASSIGN_BARRIER !== "1"
  const { getApps } = require("firebase-admin/app")
  const { getFirestore } = require("firebase-admin/firestore")
  const app = getApps()[0]
  if (!app) throw refused()
  const db = getFirestore(app)
  const ref = db.collection("_e2e_assign_barrier").doc(documentId)
  // The armed check sits inside the transaction. A read outside it can see the
  // flag, then lose it when the peer's write replaces the document with { n }.
  const joined = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (raceOnly && snap.get("armed") !== true) return false
    const current = snap.get("n")
    const n = typeof current === "number" ? current + 1 : 1
    tx.set(ref, raceOnly ? { armed: true, n } : { n })
    return true
  })
  if (!joined) return
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const snap = await ref.get()
    const n = snap.get("n")
    if (typeof n === "number" && n >= 2) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error("assign overlap barrier timed out")
}

if (process.env.SIKANDER_WORKFLOW_ASSIGN_BARRIER === "1" || process.env.SIKANDER_WORKFLOW_RACE_BARRIER === "1") {
  if (!emulatorAllowed()) throw refused()
  globalThis[HOOK] = waitForTrackedAssign
}

module.exports = { waitForTrackedAssign, HOOK }
