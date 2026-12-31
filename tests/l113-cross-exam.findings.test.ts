import { describe, expect, it } from "vitest"
import { extractFacts, findContradictionsAndAdmissions, findOmissions } from "../functions/src/d7/crossExam/findings"
import { applyOrder, questionsFromFindings } from "../functions/src/d7/crossExam/questions"
import type { LoadedSource } from "../functions/src/d7/crossExam/types"

function source(id: string, lines: Array<{ line: number; text: string }>, unread = false): LoadedSource {
  return {
    kind: "document",
    id,
    title: id,
    classification: "internal",
    unread,
    unreadReason: unread ? "unread" : null,
    lines,
    page: null,
    pageConfirmed: false,
    vaultHref: `/practice/matters/m/${id}`,
  }
}

describe("L11.3 deterministic findings", () => {
  it("extracts dates, times, places and quantities", () => {
    const facts = extractFacts(
      source("stmt", [
        { line: 1, text: "The meeting was on 15/01/2024 at 14:00 in Karachi." },
        { line: 2, text: "The consideration was Rs 500,000 and 2 acres." },
      ])
    )
    expect(facts.some((f) => f.kind === "date" && f.value === "2024-01-15")).toBe(true)
    expect(facts.some((f) => f.kind === "time" && f.value === "14:00")).toBe(true)
    expect(facts.some((f) => f.kind === "place" && f.value === "karachi")).toBe(true)
    expect(facts.some((f) => f.kind === "quantity" && f.value === "PKR:500000")).toBe(true)
    expect(facts.some((f) => f.kind === "quantity" && f.value === "acre:2")).toBe(true)
  })

  it("treats ambiguous numeric dates as ambiguous, not as a contradiction", () => {
    const witness = extractFacts(source("stmt", [{ line: 3, text: "I arrived on 12/01/2024 at 09:00." }]))
    const record = extractFacts(source("rec", [{ line: 8, text: "Attendance sheet: 11/01/2024 at 09:00." }]))
    expect(witness.some((f) => f.kind === "date" && f.ambiguous === true)).toBe(true)
    expect(record.some((f) => f.kind === "date" && f.ambiguous === true)).toBe(true)
    const findings = findContradictionsAndAdmissions(witness, record)
    expect(findings.some((f) => f.kind === "contradiction" && f.factKind === "date")).toBe(false)
    expect(findings.some((f) => f.kind === "admission" && f.factKind === "time")).toBe(true)
  })

  it("finds a date contradiction for an unambiguous numeric date and an admission of the same time", () => {
    const witness = extractFacts(source("stmt", [{ line: 3, text: "I arrived on 15/01/2024 at 09:00." }]))
    const record = extractFacts(source("rec", [{ line: 8, text: "Attendance sheet: 16/01/2024 at 09:00." }]))
    const findings = findContradictionsAndAdmissions(witness, record)
    expect(findings.some((f) => f.kind === "contradiction" && f.factKind === "date")).toBe(true)
    expect(findings.some((f) => f.kind === "admission" && f.factKind === "time")).toBe(true)
    const contra = findings.find((f) => f.kind === "contradiction")
    expect(contra?.candidateForReview).toBe(true)
    expect(contra?.witnessQuote?.text).toContain("15/01/2024")
    expect(contra?.recordQuote?.text).toContain("16/01/2024")
  })

  it("flags omissions only against lawyer-entered facts in issue that appear in the record", () => {
    const witness = [source("stmt", [{ line: 1, text: "I was present at the office." }])]
    const record = [source("rec", [{ line: 4, text: "The cheque of 12 January 2024 was presented." }])]
    const hit = findOmissions(["12 January 2024"], witness, record)
    expect(hit).toHaveLength(1)
    expect(hit[0]?.kind).toBe("omission")
    expect(hit[0]?.factInIssue).toBe("12 January 2024")
    expect(hit[0]?.recordQuote?.line).toBe(4)
    const miss = findOmissions(["a fact never in the record"], witness, record)
    expect(miss).toHaveLength(0)
    const already = findOmissions(["present at the office"], witness, record)
    expect(already).toHaveLength(0)
  })

  it("does not flag an omission when the same date appears as 12 January 2024 and 12/01/2024", () => {
    const witness = [source("stmt", [{ line: 1, text: "I arrived on 12/01/2024 at 09:00." }])]
    const record = [source("rec", [{ line: 4, text: "The cheque of 12 January 2024 was presented." }])]
    expect(findOmissions(["12 January 2024"], witness, record)).toHaveLength(0)
    expect(findOmissions(["12/01/2024"], witness, record)).toHaveLength(0)
    const otherDay = [source("stmt", [{ line: 1, text: "I arrived on 11/01/2024 at 09:00." }])]
    expect(findOmissions(["12 January 2024"], otherDay, record)).toHaveLength(1)
  })

  it("does not extract facts from unread sources", () => {
    expect(extractFacts(source("stmt", [{ line: 1, text: "12/01/2024" }], true))).toEqual([])
  })

  it("builds closed questions that quote the record and cites line not page unless confirmed", () => {
    const findings = findContradictionsAndAdmissions(
      extractFacts(source("stmt", [{ line: 2, text: "Payment was Rs 100,000." }])),
      extractFacts(source("rec", [{ line: 9, text: "Receipt: Rs 250,000." }]))
    )
    const questions = questionsFromFindings({ witnessId: "w1", witnessName: "Synthetic witness", findings })
    expect(questions.length).toBeGreaterThan(0)
    const q = questions[0]!
    expect(q.question).toContain("Rs 100,000")
    expect(q.question).toContain("Rs 250,000")
    expect(q.question).toContain("line 9")
    expect(q.page).toBeNull()
    expect(q.answerSought.length).toBeGreaterThan(10)
    expect(q.candidateForReview).toBe(true)
    expect(q.openEnded).toBe(false)
    expect(q.lawNote).toContain("[REQUIRES VERIFICATION]")
  })

  it("cites page only when the lawyer confirmed it", () => {
    const record = source("rec", [{ line: 9, text: "Receipt: Rs 250,000." }])
    record.page = 4
    record.pageConfirmed = true
    const findings = findContradictionsAndAdmissions(
      extractFacts(source("stmt", [{ line: 2, text: "Payment was Rs 100,000." }])),
      extractFacts(record)
    )
    const questions = questionsFromFindings({ witnessId: "w1", witnessName: "Synthetic witness", findings })
    expect(questions[0]?.page).toBe(4)
    expect(questions[0]?.question).toContain("page 4")
  })

  it("does not flag an omission when the lawyer entered no facts in issue", () => {
    const witness = [source("stmt", [{ line: 1, text: "I was present at the office." }])]
    const record = [source("rec", [{ line: 4, text: "The cheque of 12 January 2024 was presented." }])]
    expect(findOmissions([], witness, record)).toEqual([])
  })

  it("omission match is token-boundary based, not substring", () => {
    const witness = [source("stmt", [{ line: 1, text: "I was the officer on duty." }])]
    const record = [source("rec", [{ line: 4, text: "The officer signed the presentation in Karachi." }])]
    expect(findOmissions(["office"], witness, record)).toHaveLength(0)
    expect(findOmissions(["present"], witness, record)).toHaveLength(0)
    expect(findOmissions(["kar"], witness, record)).toHaveLength(0)
    const hit = findOmissions(["officer signed"], witness, record)
    expect(hit).toHaveLength(1)
    expect(hit[0]?.factInIssue).toBe("officer signed")
  })

  it("dedupes identical admission questions", () => {
    const witness = extractFacts(
      source("stmt", [
        { line: 1, text: "I arrived at 09:00 in Karachi." },
        { line: 2, text: "I arrived at 09:00 in Karachi." },
      ])
    )
    const record = extractFacts(source("rec", [{ line: 8, text: "Attendance sheet: 09:00 in Karachi." }]))
    const findings = findContradictionsAndAdmissions(witness, record)
    const questions = questionsFromFindings({ witnessId: "w1", witnessName: "Synthetic witness", findings })
    const admissionQs = questions.filter((q) => q.findingKind === "admission")
    const texts = admissionQs.map((q) => q.question)
    expect(texts.length).toBe(new Set(texts).size)
  })

  it("applyOrder dismisses named ids and keeps others", () => {
    const findings = findContradictionsAndAdmissions(
      extractFacts(source("stmt", [{ line: 2, text: "Payment was Rs 100,000." }])),
      extractFacts(source("rec", [{ line: 9, text: "Receipt: Rs 250,000." }]))
    )
    const questions = questionsFromFindings({ witnessId: "w1", witnessName: "Synthetic witness", findings })
    const id = questions[0]!.questionId
    const ordered = applyOrder(questions, [id], [id])
    expect(ordered[0]?.dismissed).toBe(true)
    expect(ordered[0]?.sequence).toBe(1)
  })
})
