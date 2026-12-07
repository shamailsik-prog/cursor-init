/**
 * Auditor R3: specific refusals were flattened to invalid_request / request_failed.
 * Each case asserts the status and code on the Next route and on the Functions mirror.
 */
import { randomUUID } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"

function clearProviderKeys(): void {
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

clearProviderKeys()

const docs = new Map<string, Record<string, unknown>>()
const matterReads = new Map<string, number>()
let auto = 0

function snap(path: string) {
  const data = docs.get(path)
  return {
    exists: data !== undefined,
    data: () => data,
    get: (field: string) => data?.[field],
    id: path.split("/").pop(),
  }
}

vi.mock("../functions/src/admin", () => ({
  adminDb: () => ({
    collection(name: string) {
      return {
        doc(id?: string) {
          const docId = id ?? `auto-${++auto}`
          const path = `${name}/${docId}`
          return {
            id: docId,
            path,
            get: async () => {
              if (name === "matters") {
                const seen = (matterReads.get(docId) ?? 0) + 1
                matterReads.set(docId, seen)
                if (docId === "matter-flaky" && seen >= 2) throw new Error("kms.example.internal /var/keys/secret")
                if (docId === "matter-switch" && seen >= 2) {
                  return {
                    exists: true,
                    data: () => ({ firmId: "firm-2", classification: "privileged" }),
                    get: (field: string) => (field === "firmId" ? "firm-2" : "privileged"),
                    id: docId,
                  }
                }
                if (docId === "matter-floor" && seen >= 2) {
                  return {
                    exists: true,
                    data: () => ({ firmId: "firm-1", classification: "not-a-label" }),
                    get: (field: string) => (field === "firmId" ? "firm-1" : "not-a-label"),
                    id: docId,
                  }
                }
              }
              return snap(path)
            },
            create: async (data: Record<string, unknown>) => {
              docs.set(path, data)
            },
          }
        },
      }
    },
    async runTransaction(fn: (tx: {
      getAll: (...refs: Array<{ path: string }>) => Promise<ReturnType<typeof snap>[]>
      set: (ref: { path: string }, data: Record<string, unknown>) => void
      update: (ref: { path: string }, data: Record<string, unknown>) => void
      delete: (ref: { path: string }) => void
      create: (ref: { path: string }, data: Record<string, unknown>) => void
    }) => Promise<unknown>) {
      return fn({
        getAll: async (...refs) => refs.map((ref) => snap(ref.path)),
        set(ref, data) {
          docs.set(ref.path, { ...data })
        },
        update(ref, data) {
          docs.set(ref.path, { ...(docs.get(ref.path) ?? {}), ...data })
        },
        delete(ref) {
          docs.delete(ref.path)
        },
        create(ref, data) {
          docs.set(ref.path, { ...data })
        },
      })
    },
  }),
}))

vi.mock("../functions/src/p5/auth", () => {
  class TokenRejectedError extends Error {
    uid?: string
  }
  const caller = { uid: "uid-1", firmId: "firm-1", role: "partner", clearanceLevel: "privileged-restricted" }
  return {
    TokenRejectedError,
    verifyBearer: async () => caller,
    bindHttpSession: async (decoded: { uid: string }) => ({
      caller: { ...caller, uid: decoded.uid },
      secondFactor: false,
      firm: {},
    }),
    firmlessFromToken: async () => {
      throw new Error("unused")
    },
  }
})

vi.mock("../functions/src/http/rateLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../functions/src/http/rateLimit")>()
  return { ...actual, rateLimit: async () => {}, rateLimitAnonymous: async () => {} }
})

vi.mock("@/services/d1-7/documentWorkflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/d1-7/documentWorkflow")>()
  ;(globalThis as { __realTransition?: typeof actual.transitionDocumentWorkflow }).__realTransition =
    actual.transitionDocumentWorkflow
  return { ...actual, transitionDocumentWorkflow: vi.fn(actual.transitionDocumentWorkflow) }
})

import { POST as DOCUMENTS } from "@/app/api/d1/documents/route"
import { POST as FILINGS } from "@/app/api/d4/filings/route"
import { GET as TENANCY } from "@/app/api/p5/tenancy/route"
import { POST as COURT_OPS } from "@/app/api/d2/court-ops/route"
import { transitionDocumentWorkflow } from "@/services/d1-7/documentWorkflow"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"
import { createRouter } from "../functions/src/http/router"
import { F02_NEXT_AUTHORITY_ROUTES } from "../functions/src/http/f02NextAuthority"
import { registerF02Core, runWithF02Pending, snapshotF02CoresForTests } from "@/platform/authority/f02Registry"
import { F02_COURT_OPS, F02_DOCUMENTS, F02_FILINGS, F02_TENANCY } from "@/platform/authority/f02Routes"
import {
  VAULT_CLIENT_SENTENCES,
  VAULT_GENERIC_SENTENCE,
  mapCoreResponse,
  mappedBody,
  mapThrown,
} from "@/platform/http/clientErrorPassthrough"
import { PublicError } from "@/platform/http/publicError"
import { DocumentObjectConfigurationError } from "@/platform/documents/documentObjectStoreTypes"
import { HttpError } from "../functions/src/http/errors"

const VAULT_KEY = "SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY"
const savedVaultKey = process.env[VAULT_KEY]

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined
  const record = body as { code?: unknown; error?: unknown }
  if (typeof record.code === "string") return record.code
  if (record.error && typeof record.error === "object" && typeof (record.error as { code?: unknown }).code === "string") {
    return (record.error as { code: string }).code
  }
  return undefined
}

function errorReason(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined
  const record = body as { reason?: unknown; error?: unknown }
  if (typeof record.reason === "string") return record.reason
  if (record.error && typeof record.error === "object" && typeof (record.error as { reason?: unknown }).reason === "string") {
    return (record.error as { reason: string }).reason
  }
  return undefined
}

let n = 0
const key = () => `c0de0000-0000-4000-8000-${String(++n).padStart(12, "0")}`

function nextPost(handler: (request: Request) => Promise<Response>, url: string, body: unknown) {
  return handler(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key() },
      body: JSON.stringify(body),
    })
  )
}

function collect() {
  const out = { status: 0, body: undefined as unknown }
  const res = {
    status(code: number) {
      out.status = code
      return res
    },
    set() {
      return res
    },
    json(body: unknown) {
      out.body = body
      return res
    },
  }
  return { res, out }
}

async function mirror(method: "GET" | "POST", path: string, body: Record<string, unknown>, core?: { status: number; payload: unknown }) {
  const restore = snapshotF02CoresForTests()
  if (core) {
    registerF02Core(path, method, async () => new Response(JSON.stringify(core.payload), { status: core.status }))
  }
  const { res, out } = collect()
  const raw = JSON.stringify(body)
  const headers: Record<string, string> = {
    authorization: "Bearer token",
    "x-firm-id": "firm-1",
    "content-type": "application/json",
  }
  if (method === "POST") headers["idempotency-key"] = randomUUID()
  try {
    await runWithF02Pending(new Request(`http://127.0.0.1${path}`, { method, headers, body: method === "GET" ? undefined : raw }), null, async () => {
      const route = F02_NEXT_AUTHORITY_ROUTES.find((item) => item.method === method && item.path === path)
      if (!route) throw new Error(`missing route ${method} ${path}`)
      const router = createRouter([route], { now: () => Date.parse("2026-10-23T00:00:00Z") })
      await router(
        { method, path, headers, body, rawBody: Buffer.from(method === "GET" ? "" : raw), ip: "127.0.0.1" } as never,
        res as never
      )
    })
    return out
  } finally {
    restore()
  }
}

function seedPrivilegedMatter(): void {
  docs.set("matters/matter-1", { firmId: "firm-1", classification: "privileged" })
  docs.set("matter_members/matter-1_uid-1", { firmId: "firm-1", matterId: "matter-1", userId: "uid-1" })
}

describe("client error codes pass through", () => {
  const logged: string[] = []
  let errorSpy: { mockRestore: () => void }

  beforeEach(() => {
    clearProviderKeys()
    docs.clear()
    matterReads.clear()
    resetRuntimeStoreForTests()
    logged.length = 0
    errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map((part) => (typeof part === "string" ? part : "")).join(" "))
    })
    const real = (globalThis as { __realTransition?: typeof transitionDocumentWorkflow }).__realTransition
    if (!real) throw new Error("workflow transition mock is missing its real implementation")
    vi.mocked(transitionDocumentWorkflow).mockReset()
    vi.mocked(transitionDocumentWorkflow).mockImplementation((...args) => real(...args))
  })

  afterEach(() => {
    errorSpy.mockRestore()
    if (savedVaultKey === undefined) delete process.env[VAULT_KEY]
    else process.env[VAULT_KEY] = savedVaultKey
    resetRuntimeStoreForTests()
  })

  it("API-003: a document below the matter label is 400 classification_below_matter on the route and the mirror", async () => {
    const store = getRuntimeStore()
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "labelled",
      courtId: "SHC",
      classification: "privileged",
    })
    addMember(store, matter.id, "partner_a", "firmA")
    const route = await nextPost(DOCUMENTS, "http://127.0.0.1/api/d1/documents", {
      action: "ingest",
      actorId: "partner_a",
      firmId: "firmA",
      matterId: matter.id,
      contentBase64: Buffer.from("below the matter").toString("base64"),
      sourceChannel: "web",
      classification: "internal",
    })
    const routeBody = await route.json()
    expect(route.status).toBe(400)
    expect(errorCode(routeBody)).toBe("classification_below_matter")
    expect(errorReason(routeBody)).toBe("classification")

    seedPrivilegedMatter()
    const unconfigured = await mirror("POST", F02_DOCUMENTS, {
      matterId: "matter-1",
      classification: "internal",
      sourceChannel: "web",
    })
    expect(unconfigured.status).toBe(400)
    expect(errorCode(unconfigured.body)).toBe("classification_below_matter")
    expect(errorReason(unconfigured.body)).toBe("classification")

    const flattened = await mirror(
      "POST",
      F02_DOCUMENTS,
      { classification: "internal" },
      { status: 400, payload: { error: "document classification cannot be lower than matter classification", code: "REQUEST_FAILED" } }
    )
    expect(flattened.status).toBe(400)
    expect(errorCode(flattened.body)).toBe("classification_below_matter")
    expect(errorReason(flattened.body)).toBe("classification")
  })

  it("AUTH-004: associate decide_package is 403 role_not_permitted on the route and the mirror", async () => {
    const route = await nextPost(FILINGS, "http://127.0.0.1/api/d4/filings", {
      action: "decide_package",
      actorId: "associate_a",
      packageId: "pkg-missing",
      decision: "reject",
      reason: "an associate cannot decide a package",
    })
    expect(route.status).toBe(403)
    expect(errorCode(await route.json())).toBe("role_not_permitted")

    const flattened = await mirror(
      "POST",
      F02_FILINGS,
      { action: "decide_package" },
      { status: 400, payload: { error: "partner role required", code: "REQUEST_FAILED" } }
    )
    expect(flattened.status).toBe(403)
    expect(errorCode(flattened.body)).toBe("role_not_permitted")

    const passed = await mirror(
      "POST",
      F02_FILINGS,
      {},
      { status: 403, payload: { error: "role not permitted", code: "role_not_permitted" } }
    )
    expect(passed.status).toBe(403)
    expect(errorCode(passed.body)).toBe("role_not_permitted")
  })

  it("R2A-001: an unconfigured document vault is 503 vault_unconfigured and the log has no secret", async () => {
    delete process.env[VAULT_KEY]
    const store = getRuntimeStore()
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "vault",
      courtId: "SHC",
      classification: "internal",
    })
    addMember(store, matter.id, "partner_a", "firmA")
    const route = await nextPost(DOCUMENTS, "http://127.0.0.1/api/d1/documents", {
      action: "ingest",
      actorId: "partner_a",
      firmId: "firmA",
      matterId: matter.id,
      contentBase64: Buffer.from("needs a vault").toString("base64"),
      sourceChannel: "web",
      classification: "internal",
    })
    const routeBody = await route.json()
    expect(route.status).toBe(503)
    expect(errorCode(routeBody)).toBe("vault_unconfigured")
    expect((routeBody as { error?: string }).error).toBe(VAULT_CLIENT_SENTENCES.vault_key_missing)
    expect(JSON.stringify(routeBody)).not.toContain("SIKANDER_")
    const joined = logged.join("\n")
    expect(joined).toContain("vault_unconfigured: document object store is not configured")
    expect(joined).not.toContain("SIKANDER_")
    expect(joined).not.toContain(savedVaultKey ?? "a1b2c3d4")

    logged.length = 0
    const secret = "super-secret-backend-value"
    const leaked = `Invalid encryption key length at /var/keys/secret (${secret}) via kms.example.internal`
    const flattened = await mirror(
      "POST",
      F02_DOCUMENTS,
      {},
      {
        status: 503,
        payload: { error: leaked, code: "vault_unconfigured" },
      }
    )
    expect(flattened.status).toBe(503)
    expect(errorCode(flattened.body)).toBe("vault_unconfigured")
    const flatText = JSON.stringify(flattened.body)
    expect(flatText).toContain(VAULT_GENERIC_SENTENCE)
    expect(flatText).not.toContain(secret)
    expect(flatText).not.toContain("SIKANDER_")
    expect(flatText).not.toContain("Invalid encryption key")
    expect(flatText).not.toContain("/var/keys")
    expect(flatText).not.toContain("kms.example")
    const mirrorLog = logged.join("\n")
    expect(mirrorLog).toContain("vault_unconfigured: document object store is not configured")
    expect(mirrorLog).not.toContain(secret)
    expect(mirrorLog).not.toContain("SIKANDER_")
  })

  it("R3A-004: a resolve_workflow race loser is 409 workflow_conflict on the route and the mirror", async () => {
    const store = getRuntimeStore()
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "workflow",
      courtId: "SHC",
      classification: "internal",
    })
    addMember(store, matter.id, "associate_a", "firmA")
    const ingested = await nextPost(DOCUMENTS, "http://127.0.0.1/api/d1/documents", {
      action: "ingest",
      actorId: "associate_a",
      firmId: "firmA",
      matterId: matter.id,
      contentBase64: Buffer.from("workflow bytes").toString("base64"),
      sourceChannel: "web",
      classification: "internal",
    })
    expect(ingested.status).toBe(200)
    const documentId = ((await ingested.json()) as { result: { doc: { id: string } } }).result.doc.id
    const processing = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId,
      nextStatus: "processing",
    })
    expect(processing.status).toBe(200)
    const first = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId,
      nextStatus: "complete",
    })
    expect(first.status).toBe(200)
    const again = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId,
      nextStatus: "complete",
    })
    expect(again.status).toBe(409)
    expect(errorCode(await again.json())).toBe("workflow_conflict")

    logged.length = 0
    const collision = new Error("workflow event wfe_secret already exists")
    vi.mocked(transitionDocumentWorkflow).mockRejectedValueOnce(collision)
    const raced = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId: "doc-race",
      nextStatus: "processing",
    })
    expect(raced.status).toBe(500)
    const racedBody = await raced.json()
    expect(errorCode(racedBody)).toBe("internal")
    expect(JSON.stringify(racedBody)).not.toContain("wfe_secret")
    expect(JSON.stringify(racedBody)).not.toContain("already exists")
    expect(logged.join("\n")).not.toContain("wfe_secret")
    expect(logged.join("\n")).not.toContain("already exists")

    const foreign = new Error("workflow conflict with /secret/path")
    foreign.name = "PublicError"
    Object.assign(foreign, { code: "workflow_conflict", status: 409 })
    vi.mocked(transitionDocumentWorkflow).mockRejectedValueOnce(foreign)
    const foreignRes = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId: "doc-foreign",
      nextStatus: "processing",
    })
    expect(foreignRes.status).toBe(502)
    const foreignBody = await foreignRes.json()
    expect(errorCode(foreignBody)).toBe("request_failed")
    expect(JSON.stringify(foreignBody)).not.toContain("/secret/path")
    expect(JSON.stringify(foreignBody)).not.toContain("workflow conflict")

    const invalid = new PublicError("invalid transition: queued -> queued", "invalid_transition", 400)
    vi.mocked(transitionDocumentWorkflow).mockRejectedValueOnce(invalid)
    const invalidRes = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId: "doc-invalid",
      nextStatus: "processing",
    })
    expect(invalidRes.status).toBe(400)
    const invalidBody = await invalidRes.json()
    expect(errorCode(invalidBody)).toBe("invalid_transition")
    expect(JSON.stringify(invalidBody)).not.toContain("queued")

    vi.mocked(transitionDocumentWorkflow).mockRejectedValueOnce(new PublicError("actor not permitted for this document"))
    const permittedRes = await nextPost(COURT_OPS, "http://127.0.0.1/api/d2/court-ops", {
      action: "resolve_workflow",
      actorId: "associate_a",
      documentId: "doc-permitted",
      nextStatus: "processing",
    })
    expect(permittedRes.status).toBe(400)
    const permittedBody = await permittedRes.json()
    expect((permittedBody as { error?: string }).error).toBe("actor not permitted for this document")

    const flattened = await mirror(
      "POST",
      F02_COURT_OPS,
      { action: "resolve_workflow" },
      { status: 400, payload: { error: "workflow conflict", code: "REQUEST_FAILED" } }
    )
    expect(flattened.status).toBe(409)
    expect(errorCode(flattened.body)).toBe("workflow_conflict")
  })

  it("an associate tenancy audit is 403 role_not_permitted on the route and the mirror", async () => {
    const route = await TENANCY(new Request("http://127.0.0.1/api/p5/tenancy?view=audit&actorId=associate_a&firmId=firmA"))
    expect(route.status).toBe(403)
    expect(errorCode(await route.json())).toBe("role_not_permitted")

    const flattened = await mirror(
      "GET",
      F02_TENANCY,
      {},
      { status: 400, payload: { error: "partner role required", code: "invalid_request" } }
    )
    expect(flattened.status).toBe(403)
    expect(errorCode(flattened.body)).toBe("role_not_permitted")
  })

  it("an unknown 503 stays request_failed and the log omits the upstream text", async () => {
    logged.length = 0
    const out = await mirror(
      "POST",
      F02_FILINGS,
      {},
      { status: 503, payload: { error: "database exploded near /secret/path", code: "request_failed" } }
    )
    expect(out.status).toBe(503)
    expect(errorCode(out.body)).toBe("request_failed")
    expect(JSON.stringify(out.body)).not.toContain("exploded")
    const joined = logged.join("\n")
    expect(joined).toContain("503 request_failed")
    expect(joined).not.toContain("exploded")
    expect(joined).not.toContain("/secret/path")
  })

  it("clamps a non-error status, a masked 403, and the default branch away from 200", () => {
    const dropped = mapCoreResponse({ error: "Nope!" }, 200)
    expect(dropped.status).toBe(500)
    expect(dropped.code).toBe("request_failed")
    expect(dropped.status).toBeGreaterThanOrEqual(400)
    expect(dropped.status).toBeLessThanOrEqual(599)

    const masked = mapCoreResponse({ code: "forbidden", error: "secret mask" }, 403)
    expect(masked.status).toBe(403)
    expect(masked.code).toBe("forbidden")
    expect(JSON.stringify(mappedBody(masked))).not.toContain("secret mask")

    const maskedRequest = mapCoreResponse({ code: "invalid_request", error: "hidden" }, 403)
    expect(maskedRequest.status).toBe(403)
    expect(maskedRequest.code).toBe("forbidden")

    const other = mapCoreResponse({}, 418)
    expect(other.status).toBe(418)
    expect(other.code).toBe("request_failed")

    const thrown = mapThrown(new PublicError("must not leak", "custom_code", 200))
    expect(thrown?.status).toBe(500)
    expect(thrown?.code).toBe("custom_code")
    const wild = mapThrown(new PublicError("must not leak", "custom_code", 700))
    expect(wild?.status).toBe(500)
    expect(wild && wild.status >= 400 && wild.status <= 599).toBe(true)
  })

  it("rejects near-miss codes and reasons", () => {
    for (const code of ["Request", "1bad", "bad-code", "bad code", "", "a".repeat(65), "ok\n", "ok "]) {
      const mapped = mapCoreResponse({ code, error: "secret text" }, 400)
      expect(mapped.code).not.toBe(code)
      expect(JSON.stringify(mappedBody(mapped))).not.toContain("secret text")
    }
    const exact = "a".repeat(64)
    expect(mapCoreResponse({ code: exact }, 422)).toMatchObject({ status: 422, code: exact })
    expect(mapCoreResponse({ code: "field_error", reason: "classification" }, 400).reason).toBe("classification")
    for (const reason of ["Classification", "has-hyphen", "a".repeat(41), " reason", "some_field"]) {
      expect(mapCoreResponse({ code: "field_error", reason }, 400).reason).toBeUndefined()
    }
  })

  it("maps vault codes to fixed sentences and drops every other vault message", () => {
    const leaked = "Invalid encryption key length at /var/keys/secret via kms.example.internal DOCUMENT_OBJECT_ROOT"
    const known = mapThrown(new DocumentObjectConfigurationError(leaked, "vault_key_malformed"))
    expect(known).toMatchObject({ status: 503, code: "vault_unconfigured", error: VAULT_CLIENT_SENTENCES.vault_key_malformed })
    expect(known?.error).not.toContain("Invalid encryption")
    expect(known?.error).not.toContain("/var/keys")
    expect(known?.error).not.toContain("kms.example")
    expect(known?.error).not.toContain("DOCUMENT_OBJECT_ROOT")

    const unknown = mapThrown(new DocumentObjectConfigurationError(leaked))
    expect(unknown?.error).toBe(VAULT_GENERIC_SENTENCE)
    expect(JSON.stringify(unknown)).not.toContain("/var/keys")

    const fromCore = mapCoreResponse({ code: "vault_unconfigured", error: leaked }, 503)
    expect(fromCore.error).toBe(VAULT_GENERIC_SENTENCE)
    const kept = mapCoreResponse({ code: "vault_key_missing", error: leaked }, 400)
    expect(kept.status).toBe(503)
    expect(kept.error).toBe(VAULT_CLIENT_SENTENCES.vault_key_missing)
    expect(kept.error).not.toContain("Invalid")
  })

  it("keeps logReason off the response body", () => {
    const mapped = mapCoreResponse({ error: "database exploded", code: "request_failed", logReason: "secret log line" }, 503)
    const body = mappedBody(mapped)
    expect(body).toEqual({ error: "request_failed", code: "request_failed" })
    expect(Object.prototype.hasOwnProperty.call(body, "logReason")).toBe(false)
    expect(JSON.stringify(body)).not.toContain("secret log")
    expect(JSON.stringify(body)).not.toContain("503 request_failed")
  })

  it("maps an upstream 401 invalid_grant to a generic 502", () => {
    const upstream = mapThrown(Object.assign(new Error("token at /secret/grant"), { status: 401, code: "invalid_grant" }))
    expect(upstream).toMatchObject({ status: 502, code: "request_failed", error: "request_failed" })
    expect(JSON.stringify(mappedBody(upstream!))).not.toContain("invalid_grant")
    expect(JSON.stringify(mappedBody(upstream!))).not.toContain("/secret/grant")
    expect(new HttpError(400, "invalid_request", "not_a_real_field").toErrorBody()).toEqual({ code: "invalid_request" })
    expect(new HttpError(400, "classification_below_matter", "classification").toErrorBody()).toEqual({
      code: "classification_below_matter",
      reason: "classification",
    })
    expect(new HttpError(503, "vault_unconfigured", "Invalid encryption key length /var/key").toErrorBody()).toEqual({
      code: "vault_unconfigured",
    })
    expect(mapThrown(new PublicError("actor not permitted for this document"))).toBeNull()
    expect(mapThrown(new Error("kms.example.internal /var/keys/secret"))).toBeNull()
  })

  it("covers the Functions label boundaries", async () => {
    const allowed = { status: 200, payload: { sentinel: "label-allowed" } }
    const cases: Array<{
      id: string
      classification?: string
      channel?: string
      matterLabel: string
      status: number
      code?: string
      sentinel?: boolean
    }> = [
      { id: "matter-omit", matterLabel: "privileged", status: 200, sentinel: true },
      { id: "matter-equal", classification: "privileged", matterLabel: "privileged", status: 200, sentinel: true },
      { id: "matter-below", classification: "internal", matterLabel: "privileged", status: 400, code: "classification_below_matter" },
      { id: "matter-wa", classification: "internal", channel: "whatsapp", matterLabel: "privileged", status: 200, sentinel: true },
      { id: "matter-wa-high", classification: "internal", channel: "whatsapp", matterLabel: "privileged-restricted", status: 400, code: "classification_below_matter" },
      { id: "matter-stored-unknown", classification: "privileged", matterLabel: "not-a-label", status: 403, code: "clearance" },
    ]
    for (const item of cases) {
      docs.set(`matters/${item.id}`, { firmId: "firm-1", classification: item.matterLabel })
      docs.set(`matter_members/${item.id}_uid-1`, { firmId: "firm-1", matterId: item.id, userId: "uid-1" })
      const body: Record<string, unknown> = { matterId: item.id }
      if (item.classification) body.classification = item.classification
      if (item.channel) body.sourceChannel = item.channel
      const out = await mirror("POST", F02_DOCUMENTS, body, item.sentinel ? allowed : undefined)
      expect(out.status, item.id).toBe(item.status)
      if (item.sentinel) expect(JSON.stringify(out.body), item.id).toContain("label-allowed")
      else expect(errorCode(out.body), item.id).toBe(item.code)
    }

    docs.set("matters/matter-floor", { firmId: "firm-1", classification: "privileged" })
    docs.set("matter_members/matter-floor_uid-1", { firmId: "firm-1", matterId: "matter-floor", userId: "uid-1" })
    const floored = await mirror("POST", F02_DOCUMENTS, { matterId: "matter-floor", classification: "privileged" })
    expect(floored.status).toBe(400)
    expect(errorCode(floored.body)).toBe("classification_below_matter")
    expect(JSON.stringify(floored.body)).not.toContain("not-a-label")
    matterReads.set("matter-floor", 0)
    const flooredTop = await mirror(
      "POST",
      F02_DOCUMENTS,
      { matterId: "matter-floor", classification: "privileged-restricted" },
      allowed
    )
    expect(flooredTop.status).toBe(200)
    expect(JSON.stringify(flooredTop.body)).toContain("label-allowed")

    docs.set("matters/matter-switch", { firmId: "firm-1", classification: "privileged" })
    docs.set("matter_members/matter-switch_uid-1", { firmId: "firm-1", matterId: "matter-switch", userId: "uid-1" })
    const switched = await mirror("POST", F02_DOCUMENTS, { matterId: "matter-switch", classification: "internal" })
    expect(switched.status).toBe(404)
    expect(errorCode(switched.body)).toBe("not_found")
    expect(JSON.stringify(switched.body)).not.toContain("cross")
    expect(JSON.stringify(switched.body)).not.toContain("firm-2")

    docs.set("matters/matter-flaky", { firmId: "firm-1", classification: "privileged" })
    docs.set("matter_members/matter-flaky_uid-1", { firmId: "firm-1", matterId: "matter-flaky", userId: "uid-1" })
    logged.length = 0
    const flaky = await mirror(
      "POST",
      F02_DOCUMENTS,
      { matterId: "matter-flaky", classification: "internal" },
      { status: 200, payload: { sentinel: "label-allowed" } }
    )
    expect(flaky.status).toBe(200)
    expect(JSON.stringify(flaky.body)).toContain("label-allowed")
    const flakyLog = logged.join("\n")
    expect(flakyLog).toContain("f02 document label check failed")
    expect(flakyLog).not.toContain("kms.example")
    expect(flakyLog).not.toContain("/var/keys")
  })
})
