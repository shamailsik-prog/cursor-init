/**
 * L3.5 Unreported Judgments — deterministic extract and hash. Synthetic text only. No provider keys.
 */
import { describe, expect, it } from "vitest"
import { extractJudgmentMeta } from "../src/d5/unreported/extract"
import { judgmentTextHash, normalizeJudgmentText } from "../src/d5/unreported/hash"
import { formatUnreportedCitation } from "../src/d5/unreported/citation"
import { membershipIsActive } from "../src/d5/internalDiscovery/membership"
import { openUnreportedCursor, sealUnreportedCursor, unreportedQueryHash } from "../src/d5/unreported/cursor"
import { HttpError } from "../src/http/errors"
import { retentionTargets } from "../src/retention/apply"
import { PERIOD_CLASSES_AWAITING_RATIFICATION, ageable, inventory, policyRatified, treatmentOf, type RetentionPolicy } from "../src/retention/config"
import shippedPolicy from "@/infra/retention/policy.json"

describe("L3.5 extractJudgmentMeta", () => {
  it("extracts parties, court, date, case number and coram from synthetic paste", () => {
    const text = [
      "Ali Khan versus State",
      "IN THE LAHORE HIGH COURT",
      "Crl. Appeal No. 12 of 2024",
      "Dated: 31st December, 2024",
      "CORAM: Hon'ble Mr. Justice Synthetic",
      "JUDGMENT",
      "This is synthetic unreported text for tests only.",
    ].join("\n")
    const meta = extractJudgmentMeta(text)
    expect(meta.parties).toEqual(["Ali Khan", "State"])
    expect(meta.court?.toLowerCase()).toContain("lahore high court")
    expect(meta.caseNumber).toMatch(/12 of 2024/i)
    expect(meta.decisionDate).toMatch(/31st December, 2024/)
    expect(meta.coram?.toLowerCase()).toContain("synthetic")
  })

  it("leaves missing metadata blank rather than inventing a reporter citation", () => {
    const meta = extractJudgmentMeta("A short synthetic paragraph with no caption at all.")
    expect(meta.parties).toEqual([])
    expect(meta.court).toBeNull()
    expect(meta.decisionDate).toBeNull()
    expect(meta.caseNumber).toBeNull()
    expect(meta.coram).toBeNull()
  })
})

describe("L3.5 text hash", () => {
  it("collapses whitespace so duplicate paste matches", () => {
    const a = judgmentTextHash("Hello   world\n\nCase")
    const b = judgmentTextHash("hello world case")
    expect(a).toBe(b)
    expect(normalizeJudgmentText("  A  B ")).toBe("a b")
  })
})

describe("L3.5 unreported citation provenance", () => {
  it("labels source = unreported, marks verification, and never invents a reporter cite", () => {
    const text = formatUnreportedCitation({
      title: "Synthetic caption",
      parties: ["Ali Khan", "State"],
      court: "Lahore High Court",
      decisionDate: "31 December 2024",
      caseNumber: "Crl. Appeal No. 12 of 2024",
      coram: "Hon'ble Mr. Justice Synthetic",
    })
    expect(text).toContain("(unreported)")
    expect(text).toContain("source = unreported")
    expect(text).toContain("[REQUIRES VERIFICATION]")
    expect(text).not.toMatch(/\bPLD\b/)
    expect(text).not.toMatch(/\bSCMR\b/)
    expect(text).not.toMatch(/\bPLJ\b/)
  })

  it("omits blank metadata rather than filling a reporter citation", () => {
    const text = formatUnreportedCitation({
      title: "Untitled",
      parties: [],
      court: null,
      decisionDate: null,
      caseNumber: null,
      coram: null,
    })
    expect(text).toBe("Untitled (unreported)\nsource = unreported\n[REQUIRES VERIFICATION]")
  })
})

describe("L3.5 membershipIsActive reuse", () => {
  it("treats a canonical membership row with no active field as active", () => {
    expect(membershipIsActive({ firmId: "f", matterId: "m", userId: "u" })).toBe(true)
  })

  it("denies when active is present and not true", () => {
    expect(membershipIsActive({ active: false })).toBe(false)
    expect(membershipIsActive({ active: null })).toBe(false)
    expect(membershipIsActive({ active: "yes" })).toBe(false)
    expect(membershipIsActive({ active: "true" })).toBe(false)
    expect(membershipIsActive(undefined)).toBe(false)
  })
})

describe("L3.5 unreported search cursor", () => {
  it("encrypts the last-scanned id and binds uid, firm and query hash; a mismatch or forged token is 400 invalid_cursor", () => {
    const q = unreportedQueryHash({ q: "bail", matterId: null })
    const token = sealUnreportedCursor({ uid: "u1", firmId: "f1", q, afterId: "urj_hidden" })
    expect(openUnreportedCursor(token, { uid: "u1", firmId: "f1", q }).a).toBe("urj_hidden")
    expect(token).not.toContain("urj_hidden")
    expect(token.split(".").length).toBe(3)
    expect(() => openUnreportedCursor(token, { uid: "u2", firmId: "f1", q })).toThrow(HttpError)
    expect(() => openUnreportedCursor(token, { uid: "u1", firmId: "f2", q })).toThrow(HttpError)
    expect(() =>
      openUnreportedCursor(token, { uid: "u1", firmId: "f1", q: unreportedQueryHash({ q: "other", matterId: null }) })
    ).toThrow(HttpError)
    const parts = token.split(".")
    const tag = Buffer.from(parts[2], "base64url")
    tag[0] ^= 0xff
    const forgedTag = `${parts[0]}.${parts[1]}.${tag.toString("base64url")}`
    expect(() => openUnreportedCursor(forgedTag, { uid: "u1", firmId: "f1", q })).toThrow(HttpError)
    expect(() => openUnreportedCursor("not-a-cursor", { uid: "u1", firmId: "f1", q })).toThrow(HttpError)
    for (const run of [
      () => openUnreportedCursor(token, { uid: "u2", firmId: "f1", q }),
      () => openUnreportedCursor(token, { uid: "u1", firmId: "f2", q }),
      () => openUnreportedCursor(token, { uid: "u1", firmId: "f1", q: unreportedQueryHash({ q: "other", matterId: null }) }),
      () => openUnreportedCursor(forgedTag, { uid: "u1", firmId: "f1", q }),
      () => openUnreportedCursor("not-a-cursor", { uid: "u1", firmId: "f1", q }),
    ]) {
      try {
        run()
        expect.fail("expected invalid_cursor")
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError)
        expect((err as HttpError).status).toBe(400)
        expect((err as HttpError).code).toBe("invalid_cursor")
      }
    }
  })

  it("opens a server-issued cursor after comparing equal-length tag buffers (kills OP7 left===right)", () => {
    const q = unreportedQueryHash({ q: "bail", matterId: null })
    const token = sealUnreportedCursor({ uid: "u1", firmId: "f1", q, afterId: "urj_hidden" })
    expect(() => openUnreportedCursor(token, { uid: "u1", firmId: "f1", q })).not.toThrow()
    expect(openUnreportedCursor(token, { uid: "u1", firmId: "f1", q }).a).toBe("urj_hidden")
  })

  it("fails closed in a deployed runtime when the cursor key is unset and issues no cursor", () => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      VITEST: process.env.VITEST,
      FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
      FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
      SIKANDER_CITATION_CURSOR_KEY: process.env.SIKANDER_CITATION_CURSOR_KEY,
    }
    const restore = () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    try {
      process.env.NODE_ENV = "production"
      delete process.env.VITEST
      delete process.env.FUNCTIONS_EMULATOR
      delete process.env.FIRESTORE_EMULATOR_HOST
      delete process.env.SIKANDER_CITATION_CURSOR_KEY
      expect(() => sealUnreportedCursor({ uid: "u1", firmId: "f1", q: "q", afterId: "id" })).toThrow(HttpError)
      try {
        sealUnreportedCursor({ uid: "u1", firmId: "f1", q: "q", afterId: "id" })
        expect.fail("expected 503")
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError)
        expect((err as HttpError).status).toBe(503)
        expect((err as HttpError).code).toBe("unreported_cursor_unconfigured")
      }
      process.env.NODE_ENV = "development"
      expect(() => sealUnreportedCursor({ uid: "u1", firmId: "f1", q: "q", afterId: "id" })).toThrow(HttpError)
    } finally {
      restore()
    }
  })
})

describe("L3.5 unreported retention inventory", () => {
  it("keys matter-bound rows on matterId, ages firm-wide rows on createdAt, and stays PROPOSED", () => {
    const store = inventory().stores.find((row) => row.id === "firestore:unreported_judgments")
    expect(store).toBeDefined()
    expect(store?.profile).toBe("unreported_firm_library")
    expect(store?.profile).not.toBe("matter_content")
    expect(store?.key).toEqual({ kind: "field", field: "matterId" })
    expect(store?.ageField).toEqual({ field: "createdAt", type: "timestamp" })
    expect(ageable(store!)).toBe(true)
    expect(treatmentOf(store!, "purge")).toBe("purge")
    expect(treatmentOf(store!, "retain")).toBe("retained")
    expect(shippedPolicy.status).toMatch(/PROPOSED/)
    expect(shippedPolicy.ratifiedBy).toBeNull()
    expect(policyRatified(shippedPolicy as unknown as RetentionPolicy)).toBe(false)
    expect(shippedPolicy.classes.unreported_firm_library.periodDays).toBeNull()
    expect(shippedPolicy.classes.unreported_firm_library.periodicAction).toBe("retain")
    expect(shippedPolicy.classes.unreported_firm_library.legalHold).toBe(false)
    expect(shippedPolicy.classes.unreported_firm_library.periodBasis).toBe("row_age")
    expect(shippedPolicy.classes.unreported_firm_library.proposed?.periodDays).toBe(2190)
    expect(shippedPolicy.classes.unreported_firm_library.proposed?.periodicAction).toBe("purge")
    expect(PERIOD_CLASSES_AWAITING_RATIFICATION.has("unreported_firm_library")).toBe(true)
    expect(retentionTargets(shippedPolicy as unknown as RetentionPolicy, Date.parse("2026-12-16T00:00:00.000Z")).some((row) => row.store.name === "unreported_judgments")).toBe(false)
  })

  it("a ratified copy of the proposed period makes firm-wide unreported rows eligible for deletion by age", () => {
    const policy = structuredClone(shippedPolicy) as unknown as RetentionPolicy
    const proposed = shippedPolicy.classes.unreported_firm_library.proposed
    expect(proposed?.periodDays).toBe(2190)
    policy.classes.unreported_firm_library.periodDays = proposed!.periodDays
    policy.classes.unreported_firm_library.periodicAction = "purge"
    policy.ratifiedBy = "test-only"
    policy.ratifiedAt = "2026-12-16T00:00:00.000Z"
    const cutoff = Date.parse("2026-12-16T00:00:00.000Z")
    const targets = retentionTargets(policy, cutoff)
    const unreported = targets.find((row) => row.store.name === "unreported_judgments")
    expect(unreported).toBeDefined()
    expect(unreported?.action).toBe("purge")
    expect(unreported?.store.key).toEqual({ kind: "field", field: "matterId" })
    expect(unreported?.store.ageField).toEqual({ field: "createdAt", type: "timestamp" })
    expect(unreported?.cutoffMs).toBe(cutoff - 2190 * 86_400_000)
    expect(shippedPolicy.ratifiedBy).toBeNull()
    expect(shippedPolicy.classes.unreported_firm_library.periodicAction).toBe("retain")
  })
})
