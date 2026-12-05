// PR #310 (head 717eeeee) fail-first repro: PR310-E-001 loose-vault workflow-row leak after convertToMatter.
// Real production code is used for both writes:
//   - planWorkflowTransition (the PR's durable transition planner) builds the document_workflow + workflow_events rows
//     for a LOOSE document (matterId null), exactly as the Next transition path commits them;
//   - convertToMatter (functions/src/d1/looseVault/convert.ts) then binds the document to a matter.
// convertToMatter updates only documents/{id}.matterId; the workflow row and event keep matterId null, so the
// firestore.rules loose-vault branch (clerk/partner, clearance>=confidential) applies with NO membership, NO matter
// label, NO tombstone check. The secure expectation is DENY; on 717eeeee these assertions FAIL (the leak).
// Run: see leak_repro.sh (copies this into <checkout>/tests and runs it under the firestore emulator).
import { readFileSync, writeFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing"
import { doc, getDoc, setDoc } from "firebase/firestore"
import { Timestamp } from "../functions/node_modules/firebase-admin/lib/firestore/index.js"
import { adminDb } from "../functions/src/admin"
import { convertToMatter } from "../functions/src/d1/looseVault/convert"
import { planWorkflowTransition, viewStoredDocument } from "@/platform/persistence/documentWorkflowTransition"
import { readDocumentRecord } from "@/platform/d1/documentRecord"

const PROJECT = process.env.GCLOUD_PROJECT ?? "demo-pr310-leak"
const OUT = process.env.LEAK_OUT ?? "/tmp/pr310_leak_observations.json"
const F = "firmLeak"
const SENTINEL = "SENSITIVE-REASON-SENTINEL-privileged-strategy"
let testEnv: RulesTestEnvironment
const obs: Record<string, unknown> = { project: PROJECT }

async function authed(uid: string, claims: Record<string, unknown>) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", uid), { ...claims, active: true, mfaEnabled: true }, { merge: true })
  })
  const firebase = { sign_in_provider: "password", sign_in_second_factor: "phone" } as unknown as { sign_in_provider: "password" }
  return testEnv.authenticatedContext(uid, { ...claims, firebase }).firestore()
}

function looseRow(uploadedBy: string) {
  return {
    firmId: F, matterId: null, contentHash: "ab".repeat(32), sourceChannel: "bulk", classification: "confidential",
    storagePath: `fs://${F}/loose/${uploadedBy}`, isImmutable: true, byteSize: 12, mimeType: "application/pdf",
    objectVersion: 1, uploadedBy, objectBytesStatus: "available", createdAt: Timestamp.fromMillis(0),
  }
}

async function seedWorkflowViaPlanner(docId: string, tag: string) {
  const snap = await adminDb().collection("documents").doc(docId).get()
  const plan = planWorkflowTransition(viewStoredDocument(docId, snap.data(), F), { kind: "absent" }, {
    firmId: F, actorId: "partnerIn", documentId: docId, nextStatus: "processing", reason: SENTINEL,
    expectedStatus: "queued", expectedVersion: 0, observedClassification: "confidential", observedMatterId: null,
    eventId: `wfe-${tag}`, auditId: `aud-${tag}`, now: Date.now(),
  })
  if (!plan.ok) throw new Error(`planner refused: ${JSON.stringify(plan)}`)
  const strip = (o: object) => JSON.parse(JSON.stringify(o))
  await adminDb().collection("document_workflow").doc(docId).set(strip(plan.row))
  await adminDb().collection("workflow_events").doc(plan.event.id).set(strip(plan.event))
  return plan
}

async function tryGet(db: ReturnType<RulesTestEnvironment["authenticatedContext"]>["firestore"] extends () => infer R ? R : never, path: string) {
  try {
    const s = await getDoc(doc(db, path))
    return { allowed: true, exists: s.exists(), data: s.data() ?? null }
  } catch (e) {
    return { allowed: false, error: String((e as { code?: string }).code ?? e) }
  }
}

beforeAll(async () => {
  process.env.SIKANDER_FLAG_L4_LOOSE_VAULT = "true"
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync("firestore.rules", "utf8") } })
  const db = adminDb()
  // Matter MS (confidential) and MP (privileged): only partnerIn is a member.
  for (const [id, cls] of [["mSecret", "confidential"], ["mPriv", "privileged"], ["mTomb", "confidential"]] as const) {
    await db.collection("matters").doc(id).set({ firmId: F, clientId: "c1", title: `T-${id}`, classification: cls, status: "live" })
    await db.collection("matter_members").doc(`${id}_partnerIn`).set({ firmId: F, matterId: id, userId: "partnerIn", addedBy: "partnerIn", classification: cls })
  }
  for (const id of ["dConv", "dPriv", "dTomb"]) await db.collection("documents").doc(id).set(looseRow("partnerIn"))
  obs.recordReadable = readDocumentRecord("dConv", (await db.collection("documents").doc("dConv").get()).data()) !== null
  const actor = { uid: "partnerIn", firmId: F, role: "partner" as const, clearanceLevel: "privileged-restricted" as const }
  obs.plans = {
    dConv: (await seedWorkflowViaPlanner("dConv", "conv")).row,
    dPriv: (await seedWorkflowViaPlanner("dPriv", "priv")).row,
    dTomb: (await seedWorkflowViaPlanner("dTomb", "tomb")).row,
  }
  obs.convert = {
    dConv: await convertToMatter(actor, "dConv", "mSecret"),
    dPriv: await convertToMatter(actor, "dPriv", "mPriv"),
    dTomb: await convertToMatter(actor, "dTomb", "mTomb"),
  }
  await db.collection("matter_tombstones").doc("mTomb").set({ firmId: F, matterId: "mTomb", deletedAt: Date.now() })
  const after: Record<string, unknown> = {}
  for (const id of ["dConv", "dPriv", "dTomb"]) {
    after[id] = {
      documentMatterId: (await db.collection("documents").doc(id).get()).get("matterId"),
      workflowMatterId: (await db.collection("document_workflow").doc(id).get()).get("matterId"),
    }
  }
  after.eventMatterId = (await db.collection("workflow_events").doc("wfe-conv").get()).get("matterId")
  obs.afterConvert = after
  // Control row: a workflow row born matter-bound (as it would be if matterId were re-derived).
  await db.collection("documents").doc("dBound").set({ ...looseRow("partnerIn"), matterId: "mSecret" })
  await db.collection("document_workflow").doc("dBound").set({ documentId: "dBound", firmId: F, matterId: "mSecret", status: "processing", reviewerId: null, updatedAt: 1, version: 1 })
})

afterAll(async () => {
  writeFileSync(OUT, JSON.stringify(obs, null, 2))
  await testEnv?.cleanup()
})

describe("PR310-E-001 converted-document workflow rows stay loose-vault readable", () => {
  it("observes and asserts deny for a same-firm NON-member partner and clerk (clearance confidential)", async () => {
    const outsider = await authed("partnerOut", { firmId: F, role: "partner", clearanceLevel: "confidential" })
    const clerk = await authed("clerkOut", { firmId: F, role: "clerk", clearanceLevel: "confidential" })
    const r: Record<string, unknown> = {}
    for (const [who, db] of [["partnerOut", outsider], ["clerkOut", clerk]] as const) {
      r[who] = {
        "documents/dConv (control: doc itself)": await tryGet(db, "documents/dConv"),
        "document_workflow/dBound (control: matter-bound row)": await tryGet(db, "document_workflow/dBound"),
        "document_workflow/dConv": await tryGet(db, "document_workflow/dConv"),
        "workflow_events/wfe-conv": await tryGet(db, "workflow_events/wfe-conv"),
        "document_workflow/dPriv (matter privileged > caller confidential)": await tryGet(db, "document_workflow/dPriv"),
        "workflow_events/wfe-priv": await tryGet(db, "workflow_events/wfe-priv"),
        "document_workflow/dTomb (matter tombstoned)": await tryGet(db, "document_workflow/dTomb"),
        "workflow_events/wfe-tomb": await tryGet(db, "workflow_events/wfe-tomb"),
      }
    }
    obs.reads = r
    // Secure expectation: every read below must be denied. On 717eeeee these fail (leak).
    const failures: string[] = []
    for (const [who, db] of [["partnerOut", outsider], ["clerkOut", clerk]] as const) {
      for (const p of ["document_workflow/dConv", "workflow_events/wfe-conv", "document_workflow/dPriv", "workflow_events/wfe-priv", "document_workflow/dTomb", "workflow_events/wfe-tomb"]) {
        try { await assertFails(getDoc(doc(db, p))) } catch { failures.push(`${who} READ ALLOWED ${p}`) }
      }
    }
    obs.leaks = failures
    expect(failures, failures.join("\n")).toEqual([])
  })
})
