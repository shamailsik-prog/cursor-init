// Review round 1, finding 4: checkPermission rows on GET paths were never persisted, the
// in-memory log grew without bound, and index-based write-through could cross-pick rows.
import { afterEach, describe, expect, it, vi } from "vitest"
import { GET as FILINGS_GET } from "@/app/api/d4/filings/route"
import { withSession } from "@/platform/http/withSession"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"
import {
  AuditLog,
  currentRequestAuditRows,
  enterSecondActorAudit,
  isAuditRowPersisted,
  markAuditRowPersisted,
  runWithRequestAudit,
} from "@/platform/audit/requestAudit"
import { setRequestAuditSinkForTests } from "@/platform/persistence/requestAuditFlush"
import type { AuditEntry } from "@/platform/spine/store"

afterEach(() => {
  vi.unstubAllEnvs()
  setRequestAuditSinkForTests(null)
  resetRuntimeStoreForTests()
})

function seedPackages() {
  const store = getRuntimeStore()
  const m = createMatter(store, { firmId: "firmA", clientId: "client_a", title: "t", courtId: "SHC", classification: "internal" })
  addMember(store, m.id, "partner_a", "firmA")
  addMember(store, m.id, "associate_a", "firmA")
  store.filingPackages.set("pkg1", {
    id: "pkg1", firmId: "firmA", matterId: m.id, draftId: "d", classification: "internal", citationStatus: "OK",
    temporalAllOk: true, status: "approved", createdBy: "partner_a", createdAt: 1, approvedBy: "partner_a", approvalReason: "r",
  } as never)
  return { store, matterId: m.id }
}

describe("request audit rows are persisted before the response (GET and POST)", () => {
  it("filings GET views persist every permission_check row they create", async () => {
    // dispatch, artifacts and annexures are frozen behind LEGACY_GOVERNANCE_CHAINS (E-24):
    // with the flag off they answer 404 before any permission check. Their audit path is
    // proven with the layer re-enabled; the frozen-default case is the next test.
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "true")
    const { store } = seedPackages()
    const flushed: AuditEntry[] = []
    setRequestAuditSinkForTests(async (rows) => {
      flushed.push(...rows)
    })
    const before = store.audit.length
    for (const view of ["dispatch", "packages", "artifacts", "annexures"]) {
      const res = await FILINGS_GET(new Request(`http://127.0.0.1/api/d4/filings?userId=partner_a&view=${view}`))
      expect(res.status).toBe(200)
    }
    const created = store.audit.slice(before).filter((row) => row.action === "permission_check")
    expect(created.length).toBeGreaterThan(0)
    expect(flushed.filter((row) => row.action === "permission_check")).toEqual(created)
    expect(created.every((row) => isAuditRowPersisted(row))).toBe(true)
  })

  it("with LEGACY_GOVERNANCE_CHAINS off, the frozen views are refused and the live package view still persists its rows", async () => {
    vi.stubEnv("SIKANDER_FLAG_LEGACY_GOVERNANCE_CHAINS", "false")
    const { store } = seedPackages()
    const flushed: AuditEntry[] = []
    setRequestAuditSinkForTests(async (rows) => {
      flushed.push(...rows)
    })
    for (const view of ["dispatch", "artifacts", "annexures"]) {
      const res = await FILINGS_GET(new Request(`http://127.0.0.1/api/d4/filings?userId=partner_a&view=${view}`))
      expect(res.status).toBe(404)
    }
    const before = store.audit.length
    const res = await FILINGS_GET(new Request("http://127.0.0.1/api/d4/filings?userId=partner_a&view=packages"))
    expect(res.status).toBe(200)
    const created = store.audit.slice(before).filter((row) => row.action === "permission_check")
    expect(created.length).toBeGreaterThan(0)
    expect(created.every((row) => isAuditRowPersisted(row) && flushed.includes(row))).toBe(true)
  })

  it("without a test sink the rows go through the audit repository (memory mode) and are marked persisted", async () => {
    const { store } = seedPackages()
    const before = store.audit.length
    const res = await FILINGS_GET(new Request("http://127.0.0.1/api/d4/filings?userId=partner_a"))
    expect(res.status).toBe(200)
    const rows = store.audit.slice(before)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => isAuditRowPersisted(row) && typeof row.id === "string")).toBe(true)
  })

  it("concurrent requests never pick up each other's rows", async () => {
    seedPackages()
    const batches: AuditEntry[][] = []
    setRequestAuditSinkForTests(async (rows) => {
      batches.push([...rows])
    })
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        FILINGS_GET(
          new Request(`http://127.0.0.1/api/d4/filings?userId=${i % 2 === 0 ? "partner_a" : "associate_a"}`)
        )
      )
    )
    expect(batches.length).toBe(6)
    for (const batch of batches) {
      expect(new Set(batch.map((row) => row.actorId)).size).toBe(1)
    }
    const all = batches.flat()
    expect(new Set(all).size).toBe(all.length)
  })

  it("the collector is per async context, by object", async () => {
    const log = new AuditLog()
    const row = (actorId: string): AuditEntry => ({ action: "x", actorId, target: "t", classification: "internal" })
    const tick = () => new Promise((r) => setTimeout(r, 1))
    const [a, b] = await Promise.all([
      runWithRequestAudit(async () => {
        log.push(row("a1"))
        await tick()
        log.push(row("a2"))
        return currentRequestAuditRows().map((r) => r.actorId)
      }),
      runWithRequestAudit(async () => {
        await tick()
        log.push(row("b1"))
        return currentRequestAuditRows().map((r) => r.actorId)
      }),
    ])
    expect(a.rows.map((r) => r.actorId)).toEqual(["a1", "a2"])
    expect(b.rows.map((r) => r.actorId)).toEqual(["b1"])
    expect(log).toHaveLength(3)
  })

  it("stamps the second actor onto audit rows pushed later in the same request", async () => {
    const log = new AuditLog()
    const outcome = await runWithRequestAudit(() => {
      enterSecondActorAudit("uid-c")
      log.push({ action: "filing_escalation_waiver_extend", actorId: "uid-a", target: "waiver-1", classification: "internal", reason: "8" })
      log.push({ action: "filing_escalation_rota_set_backup", actorId: "uid-a", target: "pkg-1", classification: "internal", reason: "uid-c" })
      return currentRequestAuditRows()
    })
    expect(outcome.rows.map((row) => row.secondActorId)).toEqual(["uid-c", "uid-c"])
    expect(outcome.rows[0]?.actorId).toBe("uid-a")
  })

  it("a failed audit write answers 503 AUDIT_UNAVAILABLE for GET and POST", async () => {
    const { matterId } = seedPackages()
    setRequestAuditSinkForTests(async () => {
      throw new Error("audit store down")
    })
    const get = await FILINGS_GET(new Request("http://127.0.0.1/api/d4/filings?userId=partner_a"))
    expect(get.status).toBe(503)
    expect(((await get.json()) as { code: string }).code).toBe("AUDIT_UNAVAILABLE")
    // A POST whose handler created audit rows it did not persist itself.
    const post = await withSession(
      new Request("http://127.0.0.1/api/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: "partner_a", matterId }),
      }),
      async () => {
        getRuntimeStore().audit.push({ action: "test_write", actorId: "partner_a", target: matterId, classification: "internal" })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
    )
    expect(post.status).toBe(503)
    expect(((await post.json()) as { code: string }).code).toBe("AUDIT_UNAVAILABLE")
  })
})

describe("the spine audit log is bounded", () => {
  const row = (i: number): AuditEntry => ({ action: `a${i}`, actorId: "u", target: "t", classification: "internal" })

  it("evicts the oldest rows beyond capacity, but only once they are persisted", () => {
    const log = new AuditLog(5)
    const rows = Array.from({ length: 8 }, (_, i) => row(i))
    for (const r of rows.slice(0, 8)) log.push(r)
    // nothing persisted yet: nothing evicted
    expect(log).toHaveLength(8)
    for (const r of rows.slice(0, 3)) markAuditRowPersisted(r)
    log.push(row(8))
    expect(log).toHaveLength(6) // three persisted evicted; unpersisted a3.. kept even above cap
    expect(log[0]?.action).toBe("a3")
    for (const r of [...log]) markAuditRowPersisted(r)
    log.push(row(9))
    expect(log).toHaveLength(5)
    expect(log.at(-1)?.action).toBe("a9")
  })

  it("array helpers still return plain arrays", () => {
    const log = new AuditLog(5)
    log.push(row(1))
    expect(Array.isArray(log.filter(() => true))).toBe(true)
    expect(log.filter(() => true)).not.toBeInstanceOf(AuditLog)
  })
})

// Final audit F8: the in-route index write-through persisted (and failed on) rows pushed by
// concurrent requests. Routes now rely on the end-of-request flush of their own rows only.
describe("a request persists only its own audit rows (final audit F8)", () => {
  it("a concurrent request's unresolvable row neither fails nor is persisted by this request", async () => {
    const store = getRuntimeStore()
    const ghost: AuditEntry = { action: "x", actorId: "ghost", target: "t", classification: "internal" }
    const realId = store.id.bind(store)
    // While matter create runs, another request (its own audit context) pushes a row whose
    // firm cannot be resolved.
    const spy = vi.spyOn(store, "id").mockImplementation((prefix: string) => {
      if (prefix === "mat") void runWithRequestAudit(() => { store.audit.push(ghost) })
      return realId(prefix)
    })
    const persistedBatches: AuditEntry[][] = []
    setRequestAuditSinkForTests(async (rows) => {
      persistedBatches.push([...rows])
    })
    const { POST: MATTERS_POST } = await import("@/app/api/d1/matters/route")
    const res = await MATTERS_POST(
      new Request("http://127.0.0.1/api/d1/matters", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "f8f8f8f8-0000-4000-8000-000000000001" },
        body: JSON.stringify({ action: "create", actorId: "partner_a", firmId: "firmA", clientId: "client_a", title: "t", courtId: "SHC", classification: "internal" }),
      })
    )
    spy.mockRestore()
    expect(res.status).toBe(200)
    expect(persistedBatches.flat()).not.toContain(ghost)
    expect(persistedBatches.flat().some((row) => row.action === "matter_create")).toBe(true)
  })
})
