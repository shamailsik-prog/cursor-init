// PR310-E-003 / L-003: court-ops resolve_workflow must commit through the same
// durable compare-and-swap as assign and review. Two Next processes share the
// Auth and Firestore emulators only. On 56713b83 the resolve writes the
// in-memory row outside that transaction: versions stay put, a second writer
// is not a 409, and the stored row gains an id field.
//
// Run: firebase emulators:exec --only auth,firestore --project demo-sikander \
//   "npx vitest run --no-file-parallelism tests/pr310-e003-resolve-workflow.two-next.test.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { mkdtempSync, openSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { FieldValue } from "firebase-admin/firestore"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { adminAuth, adminDb } from "@/tests/helpers/emulator-auth"
import { HAS_AUTH_FIRESTORE_EMULATORS } from "@/tests/helpers/emulator-require"

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 })

const ROOT = path.resolve(__dirname, "..")
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next")
const PORT_A = 3211
const PORT_B = 3212
const ENCRYPTION_KEY = randomBytes(32).toString("hex")
const SECRET_ENV = /(?:SECRET|PRIVATE_KEY|API_KEY|ACCESS_KEY|SERVICE_ACCOUNT|CREDENTIAL)/i
const WORKFLOW_FIELDS = ["documentId", "firmId", "matterId", "reviewerId", "status", "updatedAt", "version"]
const EVENT_FIELDS = ["action", "actorId", "at", "classification", "documentId", "firmId", "id", "matterId", "reason", "status"]

type Started = { port: number; child: ChildProcess; logPath: string }
type Actor = { firmId: string; uid: string; token: string; matterId: string }
type Reply = { status: number; body: unknown }

const servers: Started[] = []

function childEnv(port: number, distDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (SECRET_ENV.test(key)) delete env[key]
  }
  delete env.GOOGLE_APPLICATION_CREDENTIALS
  delete env.FIREBASE_SERVICE_ACCOUNT_JSON
  delete env.SIKANDER_DOCUMENT_OBJECT_ROOT
  delete env.SIKANDER_DOCUMENT_OBJECT_S3_ENDPOINT
  delete env.SIKANDER_DOCUMENT_OBJECT_S3_BUCKET
  delete env.SIKANDER_DOCUMENT_OBJECT_S3_ACCESS_KEY_ID
  delete env.SIKANDER_DOCUMENT_OBJECT_S3_SECRET_ACCESS_KEY
  delete env.SIKANDER_DOCUMENT_OBJECT_S3_REGION
  delete env.AWS_ACCESS_KEY_ID
  delete env.AWS_SECRET_ACCESS_KEY
  delete env.AWS_SESSION_TOKEN
  delete env.SIKANDER_AUTH_MODE
  delete env.SIKANDER_WORKFLOW_ASSIGN_BARRIER
  env.SIKANDER_AUTH_MODE = "firebase"
  if (env.SIKANDER_AUTH_MODE !== "firebase") throw new Error("Next process auth mode was not firebase")
  env.SIKANDER_PERSISTENCE_MODE = "firestore"
  env.SIKANDER_WORKFLOW_RACE_BARRIER = "1"
  const barrierRegister = path.join(ROOT, "tests/helpers/assignOverlapBarrier.cjs")
  const barrierRequire = `--require=${barrierRegister}`
  if (!env.NODE_OPTIONS?.includes(barrierRegister)) {
    env.NODE_OPTIONS = [env.NODE_OPTIONS, barrierRequire].filter(Boolean).join(" ")
  }
  env.SIKANDER_DOCUMENT_OBJECT_BACKEND = "memory"
  env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY = ENCRYPTION_KEY
  env.SIKANDER_NEXT_DIST_DIR = distDir
  env.NODE_ENV = "development"
  env.PORT = String(port)
  env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT ?? "demo-sikander"
  env.GCLOUD_PROJECT = env.FIREBASE_PROJECT_ID
  env.GOOGLE_CLOUD_PROJECT = env.FIREBASE_PROJECT_ID
  return env
}

function spawnNext(port: number, distDir: string, logPath: string): ChildProcess {
  const fd = openSync(logPath, "a", 0o600)
  return spawn(process.execPath, [NEXT_BIN, "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: ROOT,
    env: childEnv(port, distDir),
    detached: true,
    stdio: ["ignore", fd, fd],
  })
}

function startNext(port: number): Started {
  const distDir = path.join(".next-e2e-pr310-e003", String(port))
  const logDir = mkdtempSync(path.join(tmpdir(), "pr310-e003-"))
  const logPath = path.join(logDir, "next.log")
  openSync(logPath, "w", 0o600)
  const started = { port, child: spawnNext(port, distDir, logPath), logPath }
  servers.push(started)
  return started
}

async function resumeIfNudgeStopped(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 3000))
  for (const server of servers) {
    if (server.child.exitCode === null) continue
    const distDir = path.join(".next-e2e-pr310-e003", String(server.port))
    server.child = spawnNext(server.port, distDir, server.logPath)
  }
}

async function stopServers(): Promise<void> {
  for (const server of servers) {
    const pid = server.child.pid
    if (!pid) continue
    try {
      process.kill(-pid, "SIGTERM")
    } catch {
      try {
        server.child.kill("SIGTERM")
      } catch {
        /* already exited */
      }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 500))
  for (const server of servers) {
    const pid = server.child.pid
    if (!pid) continue
    try {
      process.kill(-pid, "SIGKILL")
    } catch {
      /* already exited */
    }
  }
  servers.length = 0
}

async function waitReady(server: Started): Promise<void> {
  const url = `http://127.0.0.1:${server.port}/api/g0/monitor`
  const deadline = Date.now() + 180_000
  let last = "no response"
  let restarted = false
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
      // The first `next dev` in a dist directory exits after a security nudge.
      if (!restarted) {
        restarted = true
        const distDir = path.join(".next-e2e-pr310-e003", String(server.port))
        server.child = spawnNext(server.port, distDir, server.logPath)
        await new Promise((resolve) => setTimeout(resolve, 500))
        continue
      }
      throw new Error(`next on ${server.port} exited ${server.child.exitCode}; log ${server.logPath}`)
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.status < 500) return
      last = `HTTP ${res.status}`
    } catch (err) {
      last = err instanceof Error ? err.message : "fetch failed"
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`next on ${server.port} was not ready (${last}); log ${server.logPath}`)
}

async function provision(): Promise<Actor> {
  const firmRef = adminDb().collection("firms").doc()
  const firmId = firmRef.id
  await firmRef.create({
    name: "PR310-E-003 synthetic firm",
    dataResidency: "PK",
    plan: "internal",
    createdAt: FieldValue.serverTimestamp(),
  })
  const uid = adminDb().collection("users").doc().id
  const email = `${uid.toLowerCase()}@example.test`
  const password = "emulator-pass-123"
  await adminAuth().createUser({ uid, email, password })
  await adminAuth().setCustomUserClaims(uid, {
    firmId,
    role: "partner",
    clearanceLevel: "privileged-restricted",
  })
  await adminDb().collection("users").doc(uid).create({
    firmId,
    role: "partner",
    clearanceLevel: "privileged-restricted",
    mfaEnabled: false,
    active: true,
    createdAt: FieldValue.serverTimestamp(),
  })
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST
  if (!host) throw new Error("FIREBASE_AUTH_EMULATOR_HOST is required")
  const signed = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  )
  if (!signed.ok) throw new Error(`emulator sign-in failed: ${signed.status}`)
  const { idToken } = (await signed.json()) as { idToken: string }
  const matterId = `e003-${randomUUID().slice(0, 8)}`
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    clientId: `client-${matterId}`,
    title: "PR310-E-003 synthetic matter",
    classification: "internal",
    matterNo: null,
    stage: "pre_filing",
    status: "live",
    courtId: "SHC",
    caseNumber: null,
    caseNumberStatus: "pending",
    conflictCheckId: null,
    createdBy: uid,
  })
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({
    firmId,
    matterId,
    userId: uid,
    addedBy: uid,
    classification: "internal",
    createdAt: FieldValue.serverTimestamp(),
  })
  return { firmId, uid, token: idToken, matterId }
}

function headers(actor: Actor): Record<string, string> {
  return {
    Authorization: `Bearer ${actor.token}`,
    "X-Firm-Id": actor.firmId,
    "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
  }
}

async function post(port: number, pathName: string, actor: Actor, body: unknown): Promise<Reply> {
  const res = await fetch(`http://127.0.0.1:${port}${pathName}`, {
    method: "POST",
    headers: headers(actor),
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    /* keep text */
  }
  return { status: res.status, body: parsed }
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined
  const record = body as { code?: unknown; error?: unknown }
  if (typeof record.code === "string") return record.code
  if (record.error && typeof record.error === "object") {
    const code = (record.error as { code?: unknown }).code
    if (typeof code === "string") return code
  }
  return undefined
}

async function ingest(port: number, actor: Actor, label: string): Promise<string> {
  const res = await post(port, "/api/d1/documents", actor, {
    action: "ingest",
    actorId: actor.uid,
    firmId: actor.firmId,
    matterId: actor.matterId,
    contentBase64: Buffer.from(`%PDF-pr310-e003-${label}%`).toString("base64"),
    sourceChannel: "web",
    classification: "internal",
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  const docId = (res.body as { result?: { doc?: { id?: string } } }).result?.doc?.id
  expect(docId, JSON.stringify(res.body)).toEqual(expect.any(String))
  return docId as string
}

function transition(port: number, actor: Actor, documentId: string, nextStatus: string, reason: string) {
  return post(port, "/api/d1/document-workflow", actor, {
    action: "transition",
    actorId: actor.uid,
    documentId,
    nextStatus,
    reason,
  })
}

function resolveWorkflow(port: number, actor: Actor, documentId: string, nextStatus: string, reason: string) {
  return post(port, "/api/d2/court-ops", actor, {
    action: "resolve_workflow",
    actorId: actor.uid,
    documentId,
    nextStatus,
    reason,
  })
}

function assign(port: number, actor: Actor, documentId: string) {
  return post(port, "/api/d1/document-workflow", actor, {
    action: "assign_reviewer",
    actorId: actor.uid,
    documentId,
    reviewerId: actor.uid,
  })
}

function review(port: number, actor: Actor, documentId: string, reason: string) {
  return post(port, "/api/d1/document-workflow", actor, {
    action: "review_decision",
    actorId: actor.uid,
    documentId,
    decision: "confirm_classification",
    reason,
  })
}

async function armRace(documentId: string): Promise<void> {
  await adminDb().collection("_e2e_assign_barrier").doc(documentId).set({ armed: true, n: 0 })
}

async function workflowSnap(documentId: string) {
  return adminDb().collection("document_workflow").doc(documentId).get()
}

async function eventsFor(documentId: string) {
  const snap = await adminDb().collection("workflow_events").where("documentId", "==", documentId).get()
  return snap.docs.map((entry) => entry.data())
}

function assertCleanGeneration(
  data: Record<string, unknown>,
  events: Record<string, unknown>[],
  prior: number,
  accepted: number
): void {
  expect(Object.keys(data).sort()).toEqual(WORKFLOW_FIELDS)
  expect(data).not.toHaveProperty("id")
  expect(data.version).toBe(prior + accepted)
  expect(events).toHaveLength(prior + accepted)
  for (const event of events) {
    expect(Object.keys(event).sort()).toEqual(EVENT_FIELDS)
  }
  const versions = events.map(() => data.version as number)
  expect(versions.every((version) => version === prior + accepted)).toBe(true)
}

function assertOneWinner(left: Reply, right: Reply): Reply[] {
  const wins = [left, right].filter((res) => res.status === 200)
  const losses = [left, right].filter((res) => res.status !== 200)
  expect(wins, JSON.stringify([left.body, right.body])).toHaveLength(1)
  expect(losses, JSON.stringify([left.body, right.body])).toHaveLength(1)
  expect(losses[0]?.status, JSON.stringify(losses[0]?.body)).toBe(409)
  expect(errorCode(losses[0]?.body)).toBe("workflow_conflict")
  return wins
}

describe.runIf(HAS_AUTH_FIRESTORE_EMULATORS)("PR310-E-003 resolve_workflow uses the durable workflow CAS", () => {
  let actor: Actor

  beforeAll(async () => {
    startNext(PORT_A)
    startNext(PORT_B)
    await resumeIfNudgeStopped()
    await Promise.all(servers.map((server) => waitReady(server)))
    actor = await provision()
  })

  afterAll(async () => {
    await stopServers()
    execFileSync("git", ["checkout", "--", "tsconfig.json"], { cwd: ROOT })
  })

  it("races two resolves on one generation and keeps one event per accepted transition", async () => {
    const docId = await ingest(PORT_A, actor, "self")
    const first = await transition(PORT_A, actor, docId, "processing", "seed-self")
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    await armRace(docId)
    const [left, right] = await Promise.all([
      resolveWorkflow(PORT_A, actor, docId, "review_required", "race-self-a"),
      resolveWorkflow(PORT_B, actor, docId, "review_required", "race-self-b"),
    ])
    const wins = assertOneWinner(left, right)
    expect((wins[0]?.body as { result?: { row?: { status?: string } } }).result?.row?.status).toBe("review_required")
    const stored = await workflowSnap(docId)
    const events = await eventsFor(docId)
    assertCleanGeneration((stored.data() ?? {}) as Record<string, unknown>, events, 1, wins.length)
    expect(stored.get("status")).toBe("review_required")
    expect(stored.get("version")).toBe(1 + wins.length)
  })

  it("races resolve_workflow against assign on one generation", async () => {
    const docId = await ingest(PORT_A, actor, "assign")
    await armRace(docId)
    const [resolved, assigned] = await Promise.all([
      resolveWorkflow(PORT_A, actor, docId, "processing", "race-assign"),
      assign(PORT_B, actor, docId),
    ])
    const wins = assertOneWinner(resolved, assigned)
    const stored = await workflowSnap(docId)
    const events = await eventsFor(docId)
    assertCleanGeneration((stored.data() ?? {}) as Record<string, unknown>, events, 0, wins.length)
    expect(stored.get("version")).toBe(wins.length)
  })

  it("races resolve_workflow against review on one generation", async () => {
    const docId = await ingest(PORT_A, actor, "review")
    await armRace(docId)
    const [resolved, decided] = await Promise.all([
      resolveWorkflow(PORT_A, actor, docId, "processing", "race-review"),
      review(PORT_B, actor, docId, "race-review-decision"),
    ])
    const wins = assertOneWinner(resolved, decided)
    const stored = await workflowSnap(docId)
    const events = await eventsFor(docId)
    assertCleanGeneration((stored.data() ?? {}) as Record<string, unknown>, events, 0, wins.length)
    expect(stored.get("version")).toBe(wins.length)
  })

  it("refuses a further resolve once the row is terminal and leaves the generation unchanged", async () => {
    const docId = await ingest(PORT_A, actor, "terminal")
    const versions: number[] = []
    const processing = await transition(PORT_A, actor, docId, "processing", "terminal-processing")
    expect(processing.status, JSON.stringify(processing.body)).toBe(200)
    versions.push((await workflowSnap(docId)).get("version"))
    const reviewing = await resolveWorkflow(PORT_B, actor, docId, "review_required", "terminal-review")
    expect(reviewing.status, JSON.stringify(reviewing.body)).toBe(200)
    versions.push((await workflowSnap(docId)).get("version"))
    const decided = await review(PORT_A, actor, docId, "terminal-decision")
    expect(decided.status, JSON.stringify(decided.body)).toBe(200)
    versions.push((await workflowSnap(docId)).get("version"))
    expect(versions).toEqual([1, 2, 3])
    for (let i = 1; i < versions.length; i += 1) {
      expect(versions[i]).toBeGreaterThan(versions[i - 1] ?? 0)
    }
    const before = await eventsFor(docId)
    const again = await resolveWorkflow(PORT_B, actor, docId, "complete", "terminal-again")
    expect(again.status, JSON.stringify(again.body)).toBe(409)
    expect(errorCode(again.body)).toBe("workflow_conflict")
    const stored = await workflowSnap(docId)
    const events = await eventsFor(docId)
    expect(stored.get("status")).toBe("complete")
    expect(stored.get("version")).toBe(3)
    expect(events).toHaveLength(before.length)
    expect(Object.keys(stored.data() ?? {}).sort()).toEqual(WORKFLOW_FIELDS)
    expect(stored.data()).not.toHaveProperty("id")
  })
})
