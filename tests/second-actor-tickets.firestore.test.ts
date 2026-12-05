import { afterAll, describe, expect, it } from "vitest"
import { createFirestoreTicketStore, type IssuedTicket } from "@/platform/auth/secondActorTickets"
import { hashDualControlBody } from "@/platform/auth/secondActorBinding"
import { getProductionFirestore } from "@/platform/persistence/adminFirestore"

const body = { action: "set_backup_owner", packageId: "pkg-firestore", backupOwnerId: "uid-c" }

function issued(id: string, hash: string, firstUid: string, expiresAt: number): IssuedTicket {
  return {
    approvalId: id,
    nonce: `nonce-${id}`,
    opId: `op-${id}`,
    step: "set_backup_owner",
    firstUid,
    secondUid: "uid-c",
    firmId: "firm-1",
    targetId: "pkg-firestore",
    bodyHash: hash,
    expiresAt,
    used: false,
  }
}

describe("firestore second-actor tickets", () => {
  afterAll(async () => {
    const db = await getProductionFirestore()
    for (const name of ["second_actor_approvals", "second_actor_approval_rates"]) {
      const snap = await db.collection(name).get()
      await Promise.all(snap.docs.map((row) => row.ref.delete()))
    }
  })

  it("lets a second store instance consume a ticket the first instance minted", async () => {
    const db = await getProductionFirestore()
    const left = createFirestoreTicketStore(db)
    const right = createFirestoreTicketStore(db)
    const hash = await hashDualControlBody(body)
    const ticket = issued("cross-1", hash, "uid-cross", 1_000 + 120_000)
    expect((await left.issue(ticket, 1_000)).ok).toBe(true)
    const used = await right.consume({ ...ticket, now: 1_000 })
    expect(used.ok).toBe(true)
    const again = await left.consume({ ...ticket, now: 1_000 })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.code).toBe("second_actor_replayed")
  })

  it("lets exactly one of a parallel consume race win", async () => {
    const db = await getProductionFirestore()
    const store = createFirestoreTicketStore(db)
    const hash = await hashDualControlBody(body)
    const ticket = issued("race-1", hash, "uid-race", 2_000 + 120_000)
    expect((await store.issue(ticket, 2_000)).ok).toBe(true)
    const raced = await Promise.all(Array.from({ length: 20 }, () => store.consume({ ...ticket, now: 2_000 })))
    expect(raced.filter((result) => result.ok)).toHaveLength(1)
  })

  it("stores expiresAt as a Firestore Timestamp on the ticket and the rate window", async () => {
    const db = await getProductionFirestore()
    const store = createFirestoreTicketStore(db)
    const hash = await hashDualControlBody(body)
    const expiresAt = 4_000 + 120_000
    const ticket = issued("ttl-type-1", hash, "uid-ttl", expiresAt)
    expect((await store.issue(ticket, 4_000)).ok).toBe(true)
    const saved = await db.collection("second_actor_approvals").doc(ticket.approvalId).get()
    const stamp = saved.data()?.expiresAt as { toMillis?: () => number } | number | undefined
    expect(typeof stamp).not.toBe("number")
    expect(typeof stamp).toBe("object")
    expect(stamp && typeof stamp === "object" ? stamp.toMillis?.() : null).toBe(expiresAt)
    const rate = await db.collection("second_actor_approval_rates").doc(ticket.firstUid).get()
    const rateStamp = rate.data()?.expiresAt as { toMillis?: () => number } | number | undefined
    expect(typeof rateStamp).not.toBe("number")
    expect(rateStamp && typeof rateStamp === "object" ? rateStamp.toMillis?.() : null).toBe(4_000 + 60_000)
  })

  it("denies an expired ticket without marking it used", async () => {
    const db = await getProductionFirestore()
    const store = createFirestoreTicketStore(db)
    const hash = await hashDualControlBody(body)
    const ticket = issued("expired-1", hash, "uid-expired", 3_000)
    expect((await store.issue(ticket, 1_000)).ok).toBe(true)
    const first = await store.consume({ ...ticket, now: 3_000 })
    const second = await store.consume({ ...ticket, now: 3_001 })
    expect(first.ok).toBe(false)
    expect(second.ok).toBe(false)
    if (!first.ok) expect(first.code).toBe("second_actor_expired")
    if (!second.ok) expect(second.code).toBe("second_actor_expired")
  })
})
