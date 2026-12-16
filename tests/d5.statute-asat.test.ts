import { describe, expect, it } from "vitest"
import { diffSectionRecord, isIsoDate, viewSection } from "@/functions/src/d5/asAt"
import type { SectionRecord, SectionVersion } from "@/functions/src/d5/types"

const STATUTE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Synthetic Penal Code 2099",
  shortName: "SPC 2099",
  yearEnacted: 2099,
  jurisdiction: "Federal",
  status: "in_force",
}

function version(partial: Partial<SectionVersion> & Pick<SectionVersion, "versionNo" | "effectiveFrom" | "text">): SectionVersion {
  return {
    versionId: `v${partial.versionNo}`,
    effectiveTo: null,
    title: null,
    versionConfidence: 0.9,
    amendingInstrument: null,
    ...partial,
  }
}

function record(versions: SectionVersion[]): SectionRecord {
  return {
    sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    sectionNumber: "489-F",
    chapter: null,
    currentTitle: "Synthetic dishonestly issuing a cheque",
    statute: STATUTE,
    versions,
  }
}

describe("isIsoDate", () => {
  it("accepts a real calendar day and refuses 2099-13-45", () => {
    expect(isIsoDate("2015-03-01")).toBe(true)
    expect(isIsoDate("2099-13-45")).toBe(false)
    expect(isIsoDate("2099-02-30")).toBe(false)
    expect(isIsoDate("2015-3-1")).toBe(false)
  })
})

describe("viewSection (L17.1 / Layer 19 Test 16 shape)", () => {
  const v1 = version({
    versionNo: 1,
    effectiveFrom: "2010-01-01",
    effectiveTo: "2018-06-30",
    text: "SYNTHETIC 2015-era text of s.489-F (test fixture, not an official extract).",
    amendingInstrument: { id: "i1", type: "Act", number: "1", date: "2010-01-01", title: "Synthetic enactment", gazetteRef: null },
  })
  const v2 = version({
    versionNo: 2,
    effectiveFrom: "2018-06-30",
    effectiveTo: null,
    text: "SYNTHETIC 2018-amended text of s.489-F (test fixture, not an official extract).",
    amendingInstrument: { id: "i2", type: "Act", number: "20", date: "2018-06-30", title: "Synthetic 2018 amendment", gazetteRef: "Gaz-2099-1" },
  })

  it("returns the 2015-era version as at 2015-03-01 and does not substitute the 2018 text", () => {
    const view = viewSection(record([v1, v2]), "2015-03-01")
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.current).toBe(false)
    expect(view.version.text).toBe(v1.text)
    expect(view.version.text).not.toContain("2018-amended")
  })

  it("returns the current version when asAt is omitted", () => {
    const view = viewSection(record([v1, v2]), null, Date.parse("2020-01-15T00:00:00Z"))
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.current).toBe(true)
    expect(view.version.text).toBe(v2.text)
    expect(view.version.amendingInstrument?.title).toBe("Synthetic 2018 amendment")
  })

  it("shows missing, with no text, when the corpus has no covering version", () => {
    const view = viewSection(record([v1, v2]), "2008-01-01")
    expect(view.status).toBe("missing")
    if (view.status !== "missing") return
    expect(view.reason).toBe("no_version_for_date")
    expect(view).not.toHaveProperty("version")
    expect("text" in view).toBe(false)
  })

  it("shows missing when the section has no history at all", () => {
    const view = viewSection(record([]), "2015-03-01")
    expect(view).toMatchObject({ status: "missing", reason: "no_history" })
    expect("version" in view).toBe(false)
  })

  it("shows missing when the covering version's confidence is unusable", () => {
    const weak = version({ ...v1, versionConfidence: 0.4 })
    const view = viewSection(record([weak]), "2015-03-01")
    expect(view).toMatchObject({ status: "missing", reason: "unusable_confidence" })
  })
})

describe("diffSectionRecord (same missing rule as getSection)", () => {
  const v1 = version({
    versionNo: 1,
    effectiveFrom: "2010-01-01",
    effectiveTo: "2018-06-30",
    text: "SYNTHETIC 2015-era text of s.489-F (test fixture, not an official extract).",
    amendingInstrument: { id: "i1", type: "Act", number: "1", date: "2010-01-01", title: "Synthetic enactment", gazetteRef: null },
  })
  const v2 = version({
    versionNo: 2,
    effectiveFrom: "2018-06-30",
    effectiveTo: null,
    text: "SYNTHETIC 2018-amended text of s.489-F (test fixture, not an official extract).",
    amendingInstrument: { id: "i2", type: "Act", number: "20", date: "2018-06-30", title: "Synthetic 2018 amendment", gazetteRef: "Gaz-2099-1" },
  })

  it("diffs two usable corpus versions without inventing text", () => {
    const view = diffSectionRecord(record([v1, v2]), 1, 2)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    const added = view.ops.filter((op) => op.type === "add").map((op) => op.text).join("")
    const deleted = view.ops.filter((op) => op.type === "del").map((op) => op.text).join("")
    expect(added).toContain("2018")
    expect(deleted).toContain("2015")
    expect(view.fromInstrument?.title).toBe("Synthetic enactment")
    expect(view.toInstrument?.title).toBe("Synthetic 2018 amendment")
  })

  it("returns flagged missing with no text when a side has unusable confidence", () => {
    const weak = version({ ...v1, versionConfidence: 0.4 })
    const asAt = viewSection(record([weak, v2]), "2015-03-01")
    expect(asAt).toMatchObject({ status: "missing", reason: "unusable_confidence" })
    const view = diffSectionRecord(record([weak, v2]), 1, 2)
    expect(view).toMatchObject({ status: "missing", reason: "unusable_confidence" })
    expect(view).not.toHaveProperty("ops")
    expect(JSON.stringify(view)).not.toContain(weak.text)
    expect(JSON.stringify(view)).not.toContain(v2.text)
  })

  it("returns flagged missing with no text when the later version is unusable", () => {
    const weak = version({ ...v2, versionConfidence: 0.4 })
    const view = diffSectionRecord(record([v1, weak]), 1, 2)
    expect(view).toMatchObject({ status: "missing", reason: "unusable_confidence" })
    expect(JSON.stringify(view)).not.toContain(v1.text)
    expect(JSON.stringify(view)).not.toContain(weak.text)
  })

  it("marks a version the corpus does not hold as version_missing with no text", () => {
    const view = diffSectionRecord(record([v1, v2]), 1, 9)
    expect(view).toMatchObject({ status: "missing", reason: "version_missing" })
    expect(view).not.toHaveProperty("ops")
    expect(JSON.stringify(view)).not.toContain(v1.text)
    expect(JSON.stringify(view)).not.toContain(v2.text)
  })
})
