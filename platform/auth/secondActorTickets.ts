/**
 * Server-only ticket store for a second-actor approval.
 * The HTTP routes use Firestore so two instances share one single-use ticket.
 * Unit tests inject the memory store. A memory store never leaves its process,
 * which is the failure the Firestore store exists to close.
 */
import "server-only"
import { createHash } from "node:crypto"
import { doc, runTransaction, timestampFromMillis, timestampToMillis } from "@/platform/persistence/firestoreDbModular"
import type { DualControlStep } from "@/platform/auth/secondActorBinding"

export const SECOND_ACTOR_TICKET_COLLECTION = "second_actor_approvals"
export const SECOND_ACTOR_RATE_COLLECTION = "second_actor_approval_rates"
export const SECOND_ACTOR_RATE_LIMIT = 10
export const SECOND_ACTOR_RATE_WINDOW_MS = 60_000

export type IssuedTicket = {
  approvalId: string
  nonce: string
  opId: string
  step: DualControlStep
  firstUid: string
  secondUid: string
  firmId: string
  targetId: string
  bodyHash: string
  expiresAt: number
  used: boolean
}

export type TicketIssueResult = { ok: true } | { ok: false; code: "second_actor_rate_limited" }

export type TicketConsumeInput = {
  approvalId: string
  nonce: string
  opId: string
  step: DualControlStep
  firstUid: string
  secondUid: string
  firmId: string
  targetId: string
  bodyHash: string
  now: number
}

export type TicketConsumeResult =
  | { ok: true }
  | { ok: false; code: "second_actor_unbound" | "second_actor_replayed" | "second_actor_expired" | "second_actor_mismatch" }

export interface SecondActorTicketStore {
  issue(ticket: IssuedTicket, now: number): Promise<TicketIssueResult>
  consume(input: TicketConsumeInput): Promise<TicketConsumeResult>
}

function emptyNonce(nonce: unknown): boolean {
  return typeof nonce !== "string" || nonce === ""
}

function bindingMatches(ticket: IssuedTicket, input: TicketConsumeInput, nonceOk: boolean): boolean {
  return (
    nonceOk &&
    ticket.opId === input.opId &&
    ticket.step === input.step &&
    ticket.firstUid === input.firstUid &&
    ticket.secondUid === input.secondUid &&
    ticket.firmId === input.firmId &&
    ticket.targetId === input.targetId &&
    ticket.bodyHash === input.bodyHash
  )
}

function decide(ticket: IssuedTicket | undefined, input: TicketConsumeInput, nonceOk: boolean): TicketConsumeResult {
  if (emptyNonce(input.nonce)) return { ok: false, code: "second_actor_mismatch" }
  if (!ticket) return { ok: false, code: "second_actor_unbound" }
  if (ticket.used) return { ok: false, code: "second_actor_replayed" }
  if (ticket.expiresAt <= input.now) return { ok: false, code: "second_actor_expired" }
  if (!bindingMatches(ticket, input, nonceOk)) return { ok: false, code: "second_actor_mismatch" }
  return { ok: true }
}

export function createMemoryTicketStore(): SecondActorTicketStore {
  const tickets = new Map<string, IssuedTicket>()
  const rates = new Map<string, { windowStart: number; count: number }>()
  let chain = Promise.resolve()
  const exclusive = <T>(work: () => Promise<T> | T): Promise<T> => {
    const run = chain.then(work, work)
    chain = run.then(() => undefined, () => undefined)
    return run
  }
  return {
    issue(ticket, now) {
      return exclusive(() => {
        const rate = rates.get(ticket.firstUid)
        const inside = rate !== undefined && now - rate.windowStart < SECOND_ACTOR_RATE_WINDOW_MS
        const windowStart = inside && rate ? rate.windowStart : now
        const count = inside && rate ? rate.count : 0
        if (count >= SECOND_ACTOR_RATE_LIMIT) return { ok: false as const, code: "second_actor_rate_limited" as const }
        rates.set(ticket.firstUid, { windowStart, count: count + 1 })
        tickets.set(ticket.approvalId, { ...ticket, used: false })
        return { ok: true as const }
      })
    },
    consume(input) {
      return exclusive(() => {
        if (emptyNonce(input.nonce)) return { ok: false as const, code: "second_actor_mismatch" as const }
        const ticket = tickets.get(input.approvalId)
        const nonceOk = ticket !== undefined && ticket.nonce !== "" && ticket.nonce === input.nonce
        const result = decide(ticket, input, nonceOk)
        if (result.ok && ticket) tickets.set(input.approvalId, { ...ticket, used: true })
        return result
      })
    },
  }
}

/** The value stored for a ticket nonce. The plaintext nonce never lands in Firestore. */
export function secondActorNonceHash(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex")
}

function exists(snap: { exists?: boolean | (() => boolean) }): boolean {
  if (typeof snap.exists === "function") return snap.exists()
  return snap.exists === true
}

export function createFirestoreTicketStore(db: Parameters<typeof runTransaction>[0]): SecondActorTicketStore {
  return {
    async issue(ticket, now) {
      const rateRef = doc(db, SECOND_ACTOR_RATE_COLLECTION, ticket.firstUid)
      const ticketRef = doc(db, SECOND_ACTOR_TICKET_COLLECTION, ticket.approvalId)
      return runTransaction(db, async (tx) => {
        const rateSnap = await tx.get(rateRef)
        const rate = exists(rateSnap) ? (rateSnap.data() as { windowStart?: number; count?: number } | undefined) : undefined
        const windowStart = typeof rate?.windowStart === "number" ? rate.windowStart : now
        const count = typeof rate?.count === "number" && now - windowStart < SECOND_ACTOR_RATE_WINDOW_MS ? rate.count : 0
        const freshWindow = now - windowStart >= SECOND_ACTOR_RATE_WINDOW_MS
        if (!freshWindow && count >= SECOND_ACTOR_RATE_LIMIT) {
          return { ok: false as const, code: "second_actor_rate_limited" as const }
        }
        const storedWindow = freshWindow ? now : windowStart
        tx.set(rateRef, {
          windowStart: storedWindow,
          count: freshWindow ? 1 : count + 1,
          firmId: ticket.firmId,
          expiresAt: timestampFromMillis(storedWindow + SECOND_ACTOR_RATE_WINDOW_MS),
        })
        const { nonce, ...stored } = ticket
        tx.set(ticketRef, {
          ...stored,
          used: false,
          expiresAt: timestampFromMillis(ticket.expiresAt),
          nonceHash: secondActorNonceHash(nonce),
        })
        return { ok: true as const }
      })
    },
    async consume(input) {
      if (emptyNonce(input.nonce)) return { ok: false, code: "second_actor_mismatch" }
      const ticketRef = doc(db, SECOND_ACTOR_TICKET_COLLECTION, input.approvalId)
      return runTransaction(db, async (tx) => {
        const snap = await tx.get(ticketRef)
        const raw = exists(snap)
          ? (snap.data() as { expiresAt?: unknown; used?: unknown; nonceHash?: unknown } | undefined)
          : undefined
        const expiresAt = timestampToMillis(raw?.expiresAt)
        const storedHash = typeof raw?.nonceHash === "string" ? raw.nonceHash : ""
        const nonceOk = storedHash !== "" && storedHash === secondActorNonceHash(input.nonce)
        const ticket =
          raw && expiresAt !== null
            ? ({ ...raw, nonce: nonceOk ? input.nonce : storedHash, expiresAt, used: raw.used === true } as IssuedTicket)
            : undefined
        const result = decide(ticket, input, nonceOk)
        if (result.ok && raw) tx.set(ticketRef, { ...raw, used: true })
        return result
      })
    },
  }
}

