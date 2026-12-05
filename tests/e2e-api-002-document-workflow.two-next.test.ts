// E2E-API-002: a document ingested on one Next process must transition on another.
// Two `next dev` processes share the Auth and Firestore emulators and nothing else
// (separate dist directories, separate memory). Synthetic firm only.
//
// Run: firebase emulators:exec --only auth,firestore --project demo-sikander \
//   "npx vitest run --no-file-parallelism tests/e2e-api-002-document-workflow.two-next.test.ts"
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
const PORT_A = 3201
const PORT_B = 3202
/** 32 bytes as 64 hex characters, shared by both Next processes. Generated here so the source has no key literal. */
const ENCRYPTION_KEY = randomBytes(32).toString("hex")

const SECRET_ENV = /(?:SECRET|PRIVATE_KEY|API_KEY|ACCESS_KEY|SERVICE_ACCOUNT|CREDENTIAL)/i

type Started = { port: number; child: ChildProcess; logPath: string }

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
  // The box may export insecure-dev for local suites. These processes must not inherit it.
  delete env.SIKANDER_AUTH_MODE
  env.SIKANDER_AUTH_MODE = "firebase"
  if (env.SIKANDER_AUTH_MODE !== "firebase") {
    throw new Error("Next process auth mode was not firebase")
  }
  env.SIKANDER_PERSISTENCE_MODE = "firestore"
  // Both assign requests read the generation, then wait for each other, before the write.
  // The wait is a process hook this harness registers. The service does not import it.
  env.SIKANDER_WORKFLOW_ASSIGN_BARRIER = "1"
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
  const distDir = path.join(".next-e2e-api-002", String(port))
  const logDir = mkdtempSync(path.join(tmpdir(), "e2e-api-002-"))
  const logPath = path.join(logDir, "next.log")
  openSync(logPath, "w", 0o600)
  const started = { port, child: spawnNext(port, distDir, logPath), logPath }
  servers.push(started)
  return started
}

/** The first `next dev` in a dist directory stops once to print a security nudge. Start it again. */
async function resumeIfNudgeStopped(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 3000))
  for (const server of servers) {
    if (server.child.exitCode === null) continue
    const distDir = path.join(".next-e2e-api-002", String(server.port))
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
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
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

type Actor = { firmId: string; uid: string; token: string; matterId: string }

async function provision(): Promise<Actor> {
  const firmRef = adminDb().collection("firms").doc()
  const firmId = firmRef.id
  await firmRef.create({
    name: "E2E-API-002 synthetic firm",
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
  if (!signed.ok) throw new Error(`emulator sign-in failed: ${signed.status} ${await signed.text()}`)
  const { idToken } = (await signed.json()) as { idToken: string }
  const matterId = `e2e002-${randomUUID().slice(0, 8)}`
  await adminDb().collection("matters").doc(matterId).set({
    firmId,
    clientId: `client-${matterId}`,
    title: "E2E-API-002 synthetic matter",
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

function headers(actor: Actor, key: string): Record<string, string> {
  return {
    Authorization: `Bearer ${actor.token}`,
    "X-Firm-Id": actor.firmId,
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  }
}

async function post(port: number, path: string, actor: Actor, body: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: headers(actor, randomUUID()),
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
    contentBase64: Buffer.from(`%PDF-e2e-api-002-${label}%`).toString("base64"),
    sourceChannel: "web",
    classification: "internal",
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  const docId = (res.body as { result?: { doc?: { id?: string } } }).result?.doc?.id
  expect(docId, JSON.stringify(res.body)).toEqual(expect.any(String))
  return docId as string
}

function transition(port: number, actor: Actor, documentId: string, reason: string) {
  return post(port, "/api/d1/document-workflow", actor, {
    action: "transition",
    actorId: actor.uid,
    documentId,
    nextStatus: "processing",
    reason,
  })
}

/** Five tests: same instance, cross instance, concurrent transition, concurrent assign, unknown document. */
describe.runIf(HAS_AUTH_FIRESTORE_EMULATORS)("E2E-API-002: document workflow survives a second Next process", () => {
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

  it("transitions a document on the same Next process (control)", async () => {
    const docId = await ingest(PORT_A, actor, "same")
    const res = await transition(PORT_A, actor, docId, "same-instance")
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((res.body as { result?: { row?: { status?: string } } }).result?.row?.status).toBe("processing")
  })

  it("ingests on one Next process and transitions on the other", async () => {
    const docId = await ingest(PORT_A, actor, "cross")
    const res = await transition(PORT_B, actor, docId, "cross-instance")
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((res.body as { result?: { row?: { status?: string } } }).result?.row?.status).toBe("processing")
    const stored = await adminDb().collection("document_workflow").doc(docId).get()
    expect(stored.get("status")).toBe("processing")
    expect(stored.get("version")).toBe(1)
    expect(stored.get("firmId")).toBe(actor.firmId)
  })

  it("lets exactly one of two concurrent transitions win", async () => {
    const docId = await ingest(PORT_A, actor, "race")
    const [left, right] = await Promise.all([
      transition(PORT_A, actor, docId, "race-a"),
      transition(PORT_B, actor, docId, "race-b"),
    ])
    const wins = [left, right].filter((res) => res.status === 200)
    expect(wins, JSON.stringify([left, right])).toHaveLength(1)
    const loser = [left, right].find((res) => res.status !== 200)
    expect([400, 409]).toContain(loser?.status)
    if (loser?.status === 409) expect(errorCode(loser.body)).toBe("workflow_conflict")
    const stored = await adminDb().collection("document_workflow").doc(docId).get()
    expect(stored.get("status")).toBe("processing")
    expect(stored.get("version")).toBe(1)
    const events = await adminDb().collection("workflow_events").where("documentId", "==", docId).get()
    const transitions = events.docs.filter((entry) => entry.get("action") === "status_transition")
    expect(transitions).toHaveLength(1)
    const audits = await adminDb().collection("audit_log").where("target", "==", docId).get()
    const rows = audits.docs.filter((entry) => entry.get("action") === "document_workflow_transition")
    expect(rows).toHaveLength(1)
  })

  it("lets exactly one of two concurrent reviewer assignments win", async () => {
    const docId = await ingest(PORT_A, actor, "assign")
    const assign = (port: number) =>
      post(port, "/api/d1/document-workflow", actor, {
        action: "assign_reviewer",
        actorId: actor.uid,
        documentId: docId,
        reviewerId: actor.uid,
      })
    const [left, right] = await Promise.all([assign(PORT_A), assign(PORT_B)])
    const wins = [left, right].filter((res) => res.status === 200)
    expect(wins, JSON.stringify([left, right])).toHaveLength(1)
    const loser = [left, right].find((res) => res.status !== 200)
    expect(loser?.status).toBe(409)
    expect(errorCode(loser?.body)).toBe("workflow_conflict")
    const stored = await adminDb().collection("document_workflow").doc(docId).get()
    expect(stored.get("version")).toBe(1)
    expect(stored.get("reviewerId")).toBe(actor.uid)
    const events = await adminDb().collection("workflow_events").where("documentId", "==", docId).get()
    expect(events.docs.filter((entry) => entry.get("action") === "reviewer_assigned")).toHaveLength(1)
  })

  it("returns a coded 404 for an unknown document", async () => {
    const missing = `missing-${randomUUID().slice(0, 8)}`
    const res = await transition(PORT_B, actor, missing, "absent")
    expect(res.status, JSON.stringify(res.body)).toBe(404)
    expect(errorCode(res.body)).toBe("unknown_document")
  })
})
