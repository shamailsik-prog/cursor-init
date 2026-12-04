import { describe, expect, it } from "vitest"
import { blockIfIncomplete, getChecklistForType } from "../src/d4/checklist"
import { listDocumentTypes } from "../src/d4/doctypes"
import {
  FilingChecklistIncompleteError,
  attestFilingChecklistForRelease,
  requireFilingChecklistForRelease,
} from "../src/d4/filingChecklistGate"
import { parseFilingProduced } from "../src/d4/gateOps"
import { HttpError } from "../src/http/errors"
import { completeFilingProduced } from "./filingChecklistFixture"

describe("requireFilingChecklistForRelease", () => {
  it("refuses an incomplete checklist and allows a complete one", () => {
    const open = () => requireFilingChecklistForRelease("constitutional_petition_199", {})
    expect(open).toThrow(FilingChecklistIncompleteError)
    try {
      open()
    } catch (err) {
      expect(err).toBeInstanceOf(FilingChecklistIncompleteError)
      const body = (err as FilingChecklistIncompleteError).toErrorBody()
      expect(body.code).toBe("filing_checklist_incomplete")
      expect(body.reason).toMatch(/^filing_incomplete: /)
      expect(body.missingMandatory).toEqual(expect.arrayContaining(["pleading", "vakalatnama", "court_fee"]))
      expect(Object.keys(body).sort()).toEqual(["code", "missingMandatory", "reason"])
    }
    expect(requireFilingChecklistForRelease("constitutional_petition_199", completeFilingProduced("constitutional_petition_199"))).toEqual({
      documentTypeId: "constitutional_petition_199",
      ready: true,
      reason: null,
      missingMandatory: [],
      ticks: [],
    })
  })

  it("fails closed on an empty or unknown type, and allows a type with no filing profile", () => {
    for (const id of ["", " ", undefined, 7]) {
      expect(() => requireFilingChecklistForRelease(id, {})).toThrow(FilingChecklistIncompleteError)
    }
    let unknown: FilingChecklistIncompleteError | undefined
    try {
      requireFilingChecklistForRelease("no_such_type", { manualTicks: [{ itemId: "pleading", by: "p", at: "2026-11-24" }] })
    } catch (err) {
      unknown = err as FilingChecklistIncompleteError
    }
    expect(unknown).toBeInstanceOf(FilingChecklistIncompleteError)
    expect(unknown?.toErrorBody()).toEqual({
      code: "filing_checklist_incomplete",
      reason: "unknown_type",
      missingMandatory: [],
    })
    expect(requireFilingChecklistForRelease("legal_opinion", {})).toEqual({
      documentTypeId: "legal_opinion",
      ready: true,
      reason: "no_filing_profile",
      missingMandatory: [],
      ticks: [],
    })
  })

  it("a complete produced closes every verified filing profile, and an open one does not", () => {
    for (const type of listDocumentTypes({})) {
      const known = getChecklistForType(type.id).known
      const produced = completeFilingProduced(type.id)
      if (!known) {
        expect(produced).toBeUndefined()
        expect(requireFilingChecklistForRelease(type.id, {}).reason).toBe("no_filing_profile")
        continue
      }
      expect(blockIfIncomplete(type.id, produced).blocked).toBe(false)
      expect(requireFilingChecklistForRelease(type.id, produced).ready).toBe(true)
      const open = blockIfIncomplete(type.id, {})
      if (open.blocked) {
        expect(() => requireFilingChecklistForRelease(type.id, {})).toThrow(FilingChecklistIncompleteError)
        expect(() => requireFilingChecklistForRelease(type.id, undefined)).toThrow(FilingChecklistIncompleteError)
      } else {
        expect(requireFilingChecklistForRelease(type.id, {}).ready).toBe(true)
      }
    }
  })
})

describe("attestFilingChecklistForRelease", () => {
  it("stores the server caller and the items that closed the gate, not a client by", () => {
    const produced = completeFilingProduced("constitutional_petition_199", "forged-not-a-caller")
    const at = "2026-12-04T11:00:00.000Z"
    const record = attestFilingChecklistForRelease("constitutional_petition_199", produced, "uid-1", at)
    const ids = produced?.manualTicks?.map((tick) => tick.itemId).sort()
    expect(record.ticks.map((tick) => tick.itemId).sort()).toEqual(ids)
    expect(record.ticks.length).toBeGreaterThan(0)
    for (const tick of record.ticks) {
      expect(tick.by).toBe("uid-1")
      expect(tick.at).toBe(at)
    }
    expect(JSON.stringify(record)).not.toContain("forged-not-a-caller")
    expect(JSON.stringify(record)).not.toContain("2026-11-24T00:00:00.000Z")
  })
})

describe("parseFilingProduced", () => {
  it("treats an absent value as nothing produced and rejects a shape that is not the checklist input", () => {
    expect(parseFilingProduced(undefined)).toEqual({})
    for (const bad of [null, [], "complete", 1, { ready: true }, { manualTicks: [{ itemId: "pleading", by: "p", at: "2026-11-24", done: true }] }]) {
      expect(() => parseFilingProduced(bad)).toThrow(HttpError)
      try {
        parseFilingProduced(bad)
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError)
        expect((err as HttpError).status).toBe(400)
        expect((err as HttpError).code).toBe("invalid_filing_produced")
        expect((err as HttpError).toErrorBody()).toEqual({ code: "invalid_filing_produced" })
      }
    }
  })
})

describe("HttpError body", () => {
  it("keeps every other code to { code }", () => {
    expect(new HttpError(409, "gate_blocked").toErrorBody()).toEqual({ code: "gate_blocked" })
  })
})
