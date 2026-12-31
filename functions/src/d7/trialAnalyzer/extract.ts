/**
 * Deterministic extractive Trial Brief builder. Works without AI.
 * Every fact cites a source. Undated items stay off the chronology.
 * Strengths, weaknesses and assessment are qualitative and labelled for lawyer input.
 * No confidence percentages. No invented procedural history.
 */
import { citeSource } from "./cite"
import {
  LAWYER_INPUT,
  UNREAD_REASON,
  type TrialChronologyItem,
  type TrialOrderItem,
  type TrialOverview,
  type TrialPoint,
  type TrialSourceKind,
  type TrialUnreadItem,
} from "./types"

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
}

const ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/
const DMY = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/
const NAMED = /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/i
const ORDER_LINE = /\b(order|ordered|adjourned|disposed of|dismissed|allowed|decreed)\b/i
const STRENGTH_LINE = /\b(admitted|undisputed|in favour|granted)\b/i
const WEAK_LINE = /\b(disputed|delay|limitation|contradict|missing|gap)\b/i

export type ReadableSource = {
  kind: TrialSourceKind
  id: string
  title: string
  text: string
  confirmedPage: number | null
}

export type BuiltTrialBrief = {
  chronology: TrialChronologyItem[]
  undated: TrialChronologyItem[]
  orders: TrialOrderItem[]
  unread: TrialUnreadItem[]
  overview: TrialOverview
}

function pad2(n: string): string {
  return n.length === 1 ? `0${n}` : n
}

function validYmd(year: string, month: string, day: string): string | null {
  const y = Number(year)
  const m = Number(month)
  const d = Number(day)
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return `${year}-${pad2(month)}-${pad2(day)}`
}

/** First calendar date on the line, normalised to YYYY-MM-DD, or null. */
export function extractDate(line: string): string | null {
  const iso = ISO.exec(line)
  if (iso) return validYmd(iso[1], iso[2], iso[3])
  const named = NAMED.exec(line)
  if (named) {
    const month = MONTHS[named[2].toLowerCase()]
    return month ? validYmd(named[3], month, named[1]) : null
  }
  const dmy = DMY.exec(line)
  if (dmy) return validYmd(dmy[3], dmy[2], dmy[1])
  return null
}

export function isOrderLine(line: string): boolean {
  return ORDER_LINE.test(line)
}

function clip(text: string, max = 240): string {
  const trimmed = text.replace(/\s+/g, " ").trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

function linesOf(text: string): Array<{ line: number; text: string }> {
  return text.split(/\r?\n/).map((row, index) => ({ line: index + 1, text: row }))
}

function firstContentLine(text: string): { line: number; text: string } | null {
  for (const row of linesOf(text)) {
    if (row.text.trim() !== "") return row
  }
  return null
}

function pointFrom(line: string, source: ReadableSource, lineNo: number, lawyerInput: boolean): TrialPoint {
  return {
    point: `${clip(line)} ${source.title}`,
    sourceRef: citeSource({
      kind: source.kind,
      id: source.id,
      title: source.title,
      line: lineNo,
      confirmedPage: source.confirmedPage,
    }),
    lawyerInput,
  }
}

function cited(text: string, source: ReadableSource, lineNo: number): string {
  const ref = citeSource({
    kind: source.kind,
    id: source.id,
    title: source.title,
    line: lineNo,
    confirmedPage: source.confirmedPage,
  })
  return `${clip(text)} [${ref.citation}]`
}

export function unreadItem(kind: TrialSourceKind, id: string, title: string): TrialUnreadItem {
  return { kind, id, title, reason: UNREAD_REASON }
}

export function buildBriefFromSources(
  readable: readonly ReadableSource[],
  unread: readonly TrialUnreadItem[]
): BuiltTrialBrief {
  const chronology: TrialChronologyItem[] = []
  const undated: TrialChronologyItem[] = []
  const orders: TrialOrderItem[] = []
  const strongPoints: TrialPoint[] = []
  const weakPoints: TrialPoint[] = []

  for (const source of readable) {
    let sawDate = false
    for (const row of linesOf(source.text)) {
      const text = row.text.trim()
      if (text === "") continue
      const date = extractDate(text)
      const sourceRef = citeSource({
        kind: source.kind,
        id: source.id,
        title: source.title,
        line: row.line,
        confirmedPage: source.confirmedPage,
      })
      if (date) {
        sawDate = true
        chronology.push({ date, event: clip(text), sourceRef })
      }
      if (isOrderLine(text)) {
        orders.push({
          date,
          effect: clip(text),
          stage: date ? `Order dated ${date}` : "Order date not stated in the source",
          sourceRef,
        })
      }
      if (STRENGTH_LINE.test(text) && strongPoints.length < 8) {
        strongPoints.push(pointFrom(text, source, row.line, true))
      }
      if (WEAK_LINE.test(text) && weakPoints.length < 8) {
        weakPoints.push(pointFrom(text, source, row.line, true))
      }
    }
    if (!sawDate) {
      const first = firstContentLine(source.text)
      if (first) {
        undated.push({
          date: "",
          event: clip(first.text),
          sourceRef: citeSource({
            kind: source.kind,
            id: source.id,
            title: source.title,
            line: first.line,
            confirmedPage: source.confirmedPage,
          }),
        })
      }
    }
  }

  chronology.sort((a, b) => a.date.localeCompare(b.date) || a.sourceRef.id.localeCompare(b.sourceRef.id) || a.sourceRef.line - b.sourceRef.line)
  orders.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.sourceRef.line - b.sourceRef.line)

  const firstReadable = readable[0]
  const firstLine = firstReadable ? firstContentLine(firstReadable.text) : null
  const earliest = chronology[0]
  const latestOrder = [...orders].reverse().find((row) => row.date !== null) ?? orders[orders.length - 1]

  const overview: TrialOverview = {
    caseOverview: firstReadable && firstLine
      ? cited(`Selected sources begin with ${firstReadable.title}.`, firstReadable, firstLine.line)
      : "No readable source was selected. Needs lawyer input.",
    originOfControversy: earliest
      ? `${earliest.event} [${earliest.sourceRef.citation}]`
      : undated[0]
        ? `${undated[0].event} [${undated[0].sourceRef.citation}]`
        : "The origin of the controversy is not stated in a readable selected source. Needs lawyer input.",
    chronologicalNarrative:
      chronology.length > 0
        ? chronology.map((row) => `${row.date}: ${row.event} [${row.sourceRef.citation}]`).join(" ")
        : "No dated event was found in the selected sources. Undated items are listed separately.",
    currentStage: latestOrder
      ? `${latestOrder.effect} [${latestOrder.sourceRef.citation}]`
      : "Current stage is not stated in an order in the selected sources. Needs lawyer input.",
    strongPoints:
      strongPoints.length > 0
        ? strongPoints
        : firstReadable && firstLine
          ? [
              {
                point: `${LAWYER_INPUT}: no extractive strength marker was found in the selected sources.`,
                sourceRef: citeSource({
                  kind: firstReadable.kind,
                  id: firstReadable.id,
                  title: firstReadable.title,
                  line: firstLine.line,
                  confirmedPage: firstReadable.confirmedPage,
                }),
                lawyerInput: true,
              },
            ]
          : [],
    weakPoints:
      weakPoints.length > 0
        ? weakPoints
        : firstReadable && firstLine
          ? [
              {
                point: `${LAWYER_INPUT}: no extractive weakness marker was found in the selected sources.`,
                sourceRef: citeSource({
                  kind: firstReadable.kind,
                  id: firstReadable.id,
                  title: firstReadable.title,
                  line: firstLine.line,
                  confirmedPage: firstReadable.confirmedPage,
                }),
                lawyerInput: true,
              },
            ]
          : [],
    assessmentAndNextSteps:
      "Qualitative assessment needs lawyer input. No confidence percentage is given. Next steps must be taken from the cited record, not inferred beyond it.",
  }

  return { chronology, undated, orders, unread: [...unread], overview }
}

export function renderBriefBody(brief: {
  matterId: string
  classification: string
  status: string
  chronology: TrialChronologyItem[]
  undated: TrialChronologyItem[]
  orders: TrialOrderItem[]
  unread: TrialUnreadItem[]
  overview: TrialOverview
}): string {
  const lines = [
    `Trial brief for matter ${brief.matterId}`,
    `Classification: ${brief.classification}`,
    `Status: ${brief.status}`,
    "",
    "1. Case overview",
    brief.overview.caseOverview,
    "",
    "2. Origin of the controversy",
    brief.overview.originOfControversy,
    "",
    "3. Chronological narrative",
    brief.overview.chronologicalNarrative,
    "",
    "Chronology",
    ...brief.chronology.map((row) => `${row.date} ${row.event} [${row.sourceRef.citation}]`),
    "",
    "Undated",
    ...brief.undated.map((row) => `${row.event} [${row.sourceRef.citation}]`),
    "",
    "Orders",
    ...brief.orders.map((row) => `${row.date ?? "undated"} ${row.effect} [${row.sourceRef.citation}]`),
    "",
    "Unread",
    ...brief.unread.map((row) => `${row.title} (${row.kind} ${row.id}): ${row.reason}`),
    "",
    "4. Current stage",
    brief.overview.currentStage,
    "",
    "5. Strong points",
    ...brief.overview.strongPoints.map((row) => `${row.point} [${row.sourceRef.citation}]`),
    "",
    "6. Weak points",
    ...brief.overview.weakPoints.map((row) => `${row.point} [${row.sourceRef.citation}]`),
    "",
    "7. Assessment and next steps",
    brief.overview.assessmentAndNextSteps,
  ]
  return lines.join("\n")
}
