import { describe, expect, it } from "vitest"
import { createFlowHolds } from "@/lib/console/flow-holds"

describe("flow holds", () => {
  it("stays busy until every step has released its own token", () => {
    const holds = createFlowHolds()
    const first = holds.acquire()
    const second = holds.acquire()
    expect(holds.busy).toBe(true)
    holds.release(first)
    expect(holds.busy).toBe(true)
    holds.release(first)
    expect(holds.busy).toBe(true)
    holds.release(second)
    expect(holds.busy).toBe(false)
  })
})
