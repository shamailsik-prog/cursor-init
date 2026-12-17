/**
 * M4 / M4b: every citation read goes through requireResearch.
 * A deny is 403 permission_denied. An audit failure is 503 audit_unavailable.
 * Neither path reads the corpus or the pin store.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Caller } from "../src/p5/auth"
import type { CallAudit, Session } from "../src/p5/common"

const gate = vi.hoisted(() => ({
  allow: false,
  reason: "intern-channel-denied",
  calls: [] as Array<{ action: string; matterId: string | undefined }>,
  dbHits: 0,
  reads: 0,
}))

vi.mock("../src/p5/permission", () => ({
  checkPermission: vi.fn(async (_caller: Caller, action: string, matterId?: string) => {
    gate.calls.push({ action, matterId })
    return { allow: gate.allow, reason: gate.reason }
  }),
}))

vi.mock("../src/admin", () => ({
  adminDb: () => ({
    collection: () => {
      gate.dbHits += 1
      const limited = { get: async () => ({ docs: [], size: 0 }) }
      const scoped = {
        where: () => scoped,
        limit: () => limited,
      }
      return { where: () => scoped }
    },
  }),
}))

import { resetCitationCorpusForTests, setCitationCorpusForTests } from "../src/d5/citationCorpus"
import { sealCitationCursor } from "../src/d5/citationCursor"
import {
  getCitationOp,
  getLandmarksOp,
  getTreatmentOp,
  listCitationPinsOp,
  searchCitationsOp,
} from "../src/d5/citationOps"

const caller: Caller = { uid: "user-1", firmId: "firm-1", role: "intern", clearanceLevel: "public" }
const session: Session = { caller, secondFactor: true }
const audit = { allow: async () => undefined } as CallAudit

function emptyCorpus() {
  setCitationCorpusForTests({
    source: "public_corpus",
    async search() {
      gate.reads += 1
      return { source: "public_corpus", items: [], nextCursor: null }
    },
    async landmarks() {
      gate.reads += 1
      return { source: "public_corpus", items: [], nextCursor: null, landmarkFlag: "not_on_research_view" }
    },
    async get() {
      gate.reads += 1
      return null
    },
  })
}

describe("requireResearch", () => {
  afterEach(async () => {
    gate.allow = false
    gate.reason = "intern-channel-denied"
    gate.calls = []
    gate.dbHits = 0
    gate.reads = 0
    await resetCitationCorpusForTests()
  })

  it("M4 M4b: a deny is 403, an audit failure is 503, and neither reads the corpus", async () => {
    emptyCorpus()
    const denied = [
      searchCitationsOp.run(session, { q: "2099 SCMR" }, audit),
      getLandmarksOp.run(session, { q: "2099" }, audit),
      getCitationOp.run(session, { citation: "2099 SCMR 5" }, audit),
      getTreatmentOp.run(session, { citation: "2099 SCMR 5" }, audit),
      listCitationPinsOp.run(session, { matterId: "matter-1" }, audit),
    ]
    for (const run of denied) {
      await expect(run).rejects.toMatchObject({ status: 403, code: "permission_denied" })
    }
    expect(gate.reads).toBe(0)
    expect(gate.dbHits).toBe(0)
    expect(gate.calls.every((row) => row.action === "research")).toBe(true)
    expect(gate.calls.some((row) => row.matterId === "matter-1")).toBe(true)

    gate.allow = false
    gate.reason = "audit_unavailable"
    gate.calls = []
    await expect(searchCitationsOp.run(session, { q: "2099 SCMR" }, audit)).rejects.toMatchObject({
      status: 503,
      code: "audit_unavailable",
    })
    expect(gate.reads).toBe(0)

    gate.allow = true
    gate.reason = "ok"
    const page = await searchCitationsOp.run(session, { q: "2099 SCMR" }, audit)
    expect(page).toMatchObject({ source: "public_corpus", items: [] })
    expect(gate.reads).toBe(1)
    const listed = await listCitationPinsOp.run(session, { matterId: "matter-1" }, audit)
    expect(listed).toEqual({ items: [], truncated: false })
    expect(gate.dbHits).toBe(1)
    expect(gate.calls.at(-1)).toEqual({ action: "research", matterId: "matter-1" })
  })

  it("M12: a cursor sealed for another query or reporter is 400 and does not open a page", async () => {
    emptyCorpus()
    gate.allow = true
    const otherQuery = sealCitationCursor({ kind: "search", q: "2099 SCMR", reporter: "", inner: "more" })
    await expect(searchCitationsOp.run(session, { q: "2099 YLR", cursor: otherQuery }, audit)).rejects.toMatchObject({
      status: 400,
      code: "invalid_cursor",
    })
    const otherReporter = sealCitationCursor({ kind: "search", q: "2099", reporter: "PLD", inner: "more" })
    await expect(
      searchCitationsOp.run(session, { q: "2099", reporter: "SCMR", cursor: otherReporter }, audit)
    ).rejects.toMatchObject({ status: 400, code: "invalid_cursor" })
    expect(gate.reads).toBe(0)
  })
})
