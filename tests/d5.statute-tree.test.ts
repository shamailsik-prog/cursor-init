import { describe, expect, it } from "vitest"
import { buildStatuteTree, headingKey, parseChapter, parseSectionNumber } from "@/functions/src/d5/statuteTree"

const ACT = { id: "11111111-1111-4111-8111-111111111111", name: "Synthetic Penal Code 2099", shortName: "SPC 2099", yearEnacted: 2099 }

describe("parseChapter", () => {
  it("reads Part and Chapter from the Act's own heading", () => {
    expect(parseChapter("Part II, Chapter V")).toEqual({ part: "Part II", chapter: "Chapter V", schedule: null })
  })
  it("reads a Schedule without inventing a Part", () => {
    expect(parseChapter("Schedule I")).toEqual({ part: null, chapter: null, schedule: "Schedule I" })
  })
  it("leaves a free heading as the chapter label and does not invent a Part", () => {
    expect(parseChapter("Offences against property")).toEqual({
      part: null,
      chapter: "Offences against property",
      schedule: null,
    })
  })
  it("treats blank and missing as no grouping", () => {
    expect(parseChapter(null)).toEqual({ part: null, chapter: null, schedule: null })
    expect(parseChapter("  ")).toEqual({ part: null, chapter: null, schedule: null })
  })
})

describe("parseSectionNumber", () => {
  it("keeps a hyphenated section as one section (489-F is not a sub-section of 489)", () => {
    expect(parseSectionNumber("489-F")).toEqual({ section: "489-F", subsection: null, clause: null })
  })
  it("splits 12(2) into section and sub-section", () => {
    expect(parseSectionNumber("12(2)")).toEqual({ section: "12", subsection: "2", clause: null })
  })
  it("splits 12(2)(a) into section, sub-section and clause", () => {
    expect(parseSectionNumber("12(2)(a)")).toEqual({ section: "12", subsection: "2", clause: "a" })
  })
})

describe("buildStatuteTree", () => {
  it("builds Act > Part > Chapter > Section > sub-section from corpus rows", () => {
    const tree = buildStatuteTree(ACT, [
      {
        id: "22222222-2222-4222-8222-222222222222",
        statuteId: ACT.id,
        sectionNumber: "12(2)",
        chapter: "Part I, Chapter II",
        currentTitle: "Synthetic sub-section 12(2)",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        statuteId: ACT.id,
        sectionNumber: "12",
        chapter: "Part I, Chapter II",
        currentTitle: "Synthetic section 12",
      },
    ])
    const kinds = tree.map((n) => n.kind)
    expect(kinds).toEqual(["act", "part", "chapter", "section", "subsection"])
    const section = tree.find((n) => n.kind === "section")
    const sub = tree.find((n) => n.kind === "subsection")
    expect(section?.label).toBe("12")
    expect(section?.sectionId).toBe("33333333-3333-4333-8333-333333333333")
    expect(sub?.label).toBe("(2)")
    expect(sub?.sectionId).toBe("22222222-2222-4222-8222-222222222222")
    expect(sub?.parentId).toBe(section?.id)
    expect(tree.every((n) => n.id.startsWith("node:"))).toBe(true)
  })

  it("omits empty Part/Chapter levels instead of inventing them", () => {
    const tree = buildStatuteTree(ACT, [
      {
        id: "44444444-4444-4444-8444-444444444444",
        statuteId: ACT.id,
        sectionNumber: "489-F",
        chapter: null,
        currentTitle: "Synthetic dishonestly issuing a cheque",
      },
    ])
    expect(tree.map((n) => n.kind)).toEqual(["act", "section"])
    expect(tree[1]?.sectionId).toBe("44444444-4444-4444-8444-444444444444")
    expect(tree[1]?.label).toBe("489-F")
  })

  it("keeps the same section number under two Parts as distinct openable nodes", () => {
    const partI = "c1111111-c111-4111-8111-111111111111"
    const partII = "c2222222-c222-4222-8222-222222222222"
    const tree = buildStatuteTree(ACT, [
      {
        id: partI,
        statuteId: ACT.id,
        sectionNumber: "1",
        chapter: "Part I, Chapter I",
        currentTitle: "Synthetic Part I s.1",
      },
      {
        id: partII,
        statuteId: ACT.id,
        sectionNumber: "1",
        chapter: "Part II, Chapter I",
        currentTitle: "Synthetic Part II s.1",
      },
    ])
    const sections = tree.filter((n) => n.kind === "section")
    expect(sections).toHaveLength(2)
    expect(sections[0]?.id).not.toBe(sections[1]?.id)
    expect(sections[0]?.sectionId).toBe(partI)
    expect(sections[1]?.sectionId).toBe(partII)
    expect(sections[0]?.parentId).not.toBe(sections[1]?.parentId)
  })

  it("merges headings only after normalising case and whitespace, and keeps the free-text label", () => {
    expect(headingKey("OFFENCES  AGAINST PROPERTY")).toBe(headingKey("Offences against property"))
    const first = "d1111111-d111-4111-8111-111111111111"
    const second = "d2222222-d222-4222-8222-222222222222"
    const tree = buildStatuteTree(ACT, [
      {
        id: first,
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: "Offences against property",
        currentTitle: null,
      },
      {
        id: second,
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: "OFFENCES  AGAINST PROPERTY",
        currentTitle: "Synthetic later heading",
      },
    ])
    const chapters = tree.filter((n) => n.kind === "chapter")
    const sections = tree.filter((n) => n.kind === "section")
    expect(chapters).toHaveLength(1)
    expect(chapters[0]?.label).toBe("Offences against property")
    expect(sections).toHaveLength(1)
    expect(sections[0]?.label).toBe("6")
    expect(sections[0]?.sectionId).toBe(first)
    expect(sections[0]?.parentId).toBe(chapters[0]?.id)
  })

  it("keeps three s.6 rows under Order XX, Order XXI and Preliminary as three openable nodes", () => {
    // [REQUIRES VERIFICATION] whether a live CPC corpus stores Orders as free-text chapter
    // headings on statute_section.chapter. This probe is the tree contract if it does.
    const orderXx = "aa111111-aa11-4111-8111-111111111111"
    const orderXxi = "bb222222-bb22-4222-8222-222222222222"
    const preliminary = "cc333333-cc33-4333-8333-333333333333"
    const tree = buildStatuteTree(ACT, [
      {
        id: orderXx,
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: "Order XX",
        currentTitle: "Synthetic Order XX r.6",
      },
      {
        id: orderXxi,
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: "Order XXI",
        currentTitle: "Synthetic Order XXI r.6",
      },
      {
        id: preliminary,
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: "Preliminary",
        currentTitle: "Synthetic Preliminary s.6",
      },
    ])
    const chapters = tree.filter((n) => n.kind === "chapter")
    const sections = tree.filter((n) => n.kind === "section")
    expect(chapters.map((n) => n.label)).toEqual(["Order XX", "Order XXI", "Preliminary"])
    expect(sections).toHaveLength(3)
    expect(new Set(sections.map((n) => n.id)).size).toBe(3)
    expect(sections.map((n) => n.sectionId)).toEqual([orderXx, orderXxi, preliminary])
    expect(sections.every((n) => typeof n.sectionId === "string" && n.sectionId.length > 0)).toBe(true)
    expect(new Set(sections.map((n) => n.parentId))).toEqual(new Set(chapters.map((n) => n.id)))
  })

  it("keeps identically labelled chapters under different Parts as distinct nodes", () => {
    const tree = buildStatuteTree(ACT, [
      {
        id: "66666666-6666-4666-8666-666666666666",
        statuteId: ACT.id,
        sectionNumber: "1",
        chapter: "Part I, Chapter I",
        currentTitle: "Synthetic Part I Chapter I s.1",
      },
      {
        id: "77777777-7777-4777-8777-777777777777",
        statuteId: ACT.id,
        sectionNumber: "100",
        chapter: "Part II, Chapter I",
        currentTitle: "Synthetic Part II Chapter I s.100",
      },
    ])
    const parts = tree.filter((n) => n.kind === "part")
    const chapters = tree.filter((n) => n.kind === "chapter")
    expect(parts.map((n) => n.label)).toEqual(["Part I", "Part II"])
    expect(chapters).toHaveLength(2)
    expect(chapters[0]?.id).not.toBe(chapters[1]?.id)
    expect(chapters[0]?.parentId).toBe(parts[0]?.id)
    expect(chapters[1]?.parentId).toBe(parts[1]?.id)
    const s1 = tree.find((n) => n.sectionId === "66666666-6666-4666-8666-666666666666")
    const s100 = tree.find((n) => n.sectionId === "77777777-7777-4777-8777-777777777777")
    expect(s1?.parentId).toBe(chapters[0]?.id)
    expect(s100?.parentId).toBe(chapters[1]?.id)
  })

  it("keeps identically numbered sub-sections under two Schedules as distinct openable nodes", () => {
    const scheduleI = "88888888-8888-4888-8888-888888888888"
    const scheduleII = "99999999-9999-4999-8999-999999999999"
    const tree = buildStatuteTree(ACT, [
      {
        id: scheduleI,
        statuteId: ACT.id,
        sectionNumber: "1(1)",
        chapter: "Schedule I",
        currentTitle: "Synthetic Schedule I form 1(1)",
      },
      {
        id: scheduleII,
        statuteId: ACT.id,
        sectionNumber: "1(1)",
        chapter: "Schedule II",
        currentTitle: "Synthetic Schedule II form 1(1)",
      },
    ])
    const schedules = tree.filter((n) => n.kind === "schedule")
    const subsections = tree.filter((n) => n.kind === "subsection")
    expect(schedules.map((n) => n.label)).toEqual(["Schedule I", "Schedule II"])
    expect(subsections).toHaveLength(2)
    expect(subsections[0]?.id).not.toBe(subsections[1]?.id)
    expect(subsections[0]?.parentId).not.toBe(subsections[1]?.parentId)
    expect(subsections[0]?.sectionId).toBe(scheduleI)
    expect(subsections[1]?.sectionId).toBe(scheduleII)
    expect(tree.filter((n) => n.sectionId === scheduleI)).toHaveLength(1)
    expect(tree.filter((n) => n.sectionId === scheduleII)).toHaveLength(1)
  })

  it("keeps identically numbered clauses under two Schedules as distinct openable nodes", () => {
    const scheduleI = "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    const scheduleII = "bbbb2222-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    const tree = buildStatuteTree(ACT, [
      {
        id: scheduleI,
        statuteId: ACT.id,
        sectionNumber: "1(1)(a)",
        chapter: "Schedule I",
        currentTitle: "Synthetic Schedule I clause 1(1)(a)",
      },
      {
        id: scheduleII,
        statuteId: ACT.id,
        sectionNumber: "1(1)(a)",
        chapter: "Schedule II",
        currentTitle: "Synthetic Schedule II clause 1(1)(a)",
      },
    ])
    const clauses = tree.filter((n) => n.kind === "clause")
    expect(clauses).toHaveLength(2)
    expect(clauses[0]?.id).not.toBe(clauses[1]?.id)
    expect(clauses[0]?.sectionId).toBe(scheduleI)
    expect(clauses[1]?.sectionId).toBe(scheduleII)
  })

  it("falls back to the section number when currentTitle is missing", () => {
    const tree = buildStatuteTree(ACT, [
      {
        id: "e1111111-e111-4111-8111-111111111111",
        statuteId: ACT.id,
        sectionNumber: "6",
        chapter: null,
        currentTitle: null,
      },
    ])
    const section = tree.find((n) => n.kind === "section")
    expect(section?.label).toBe("6")
    expect(section?.title).toBe("6")
  })

  it("ignores sections of another statute", () => {
    const tree = buildStatuteTree(ACT, [
      {
        id: "55555555-5555-4555-8555-555555555555",
        statuteId: "99999999-9999-4999-8999-999999999999",
        sectionNumber: "1",
        chapter: null,
        currentTitle: "Other act",
      },
    ])
    expect(tree.map((n) => n.kind)).toEqual(["act"])
  })
})
