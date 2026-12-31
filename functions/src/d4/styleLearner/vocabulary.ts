/**
 * Closed feature vocabulary for Style Learner — no source text may be stored on profiles or feedback.
 */
import { createHash } from "node:crypto"

export const HEADING_KNOWN_SLOTS = [
  "facts",
  "grounds",
  "prayer",
  "verification",
  "title",
  "jurisdiction",
  "maintainability",
  "introduction",
  "arguments",
  "chronology",
  "annexures",
  "reply",
  "relief",
] as const

export type HeadingSlotId = (typeof HEADING_KNOWN_SLOTS)[number] | `h_${string}`

export const OPENING_SLOTS = [
  "court_caption",
  "case_reference",
  "salutation",
  "numbered_section",
  "neutral",
] as const
export type OpeningSlot = (typeof OPENING_SLOTS)[number]

export const CLOSING_SLOTS = [
  "respectful_submitted",
  "prayer",
  "verification",
  "dated_block",
  "neutral",
] as const
export type ClosingSlot = (typeof CLOSING_SLOTS)[number]

export const NUMBERING_STYLES = [
  "decimal_section",
  "decimal_subsection",
  "paren_lower_alpha",
  "paren_lower_roman",
  "roman_upper",
  "other",
] as const
export type NumberingStyle = (typeof NUMBERING_STYLES)[number]

const KNOWN_HEADING_ALIASES: Record<string, (typeof HEADING_KNOWN_SLOTS)[number]> = {
  facts: "facts",
  fact: "facts",
  grounds: "grounds",
  ground: "grounds",
  prayer: "prayer",
  prayers: "prayer",
  verification: "verification",
  title: "title",
  jurisdiction: "jurisdiction",
  maintainability: "maintainability",
  introduction: "introduction",
  intro: "introduction",
  arguments: "arguments",
  argument: "arguments",
  chronology: "chronology",
  annexures: "annexures",
  annexure: "annexures",
  reply: "reply",
  relief: "relief",
}

function normaliseHeadingKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

/** Map a heading label to a closed slot id; never return the raw label. */
export function headingSlotId(label: string): HeadingSlotId {
  const key = normaliseHeadingKey(label).replace(/\s+/g, "_")
  if (key in KNOWN_HEADING_ALIASES) return KNOWN_HEADING_ALIASES[key]!
  const compact = normaliseHeadingKey(label)
  for (const [alias, slot] of Object.entries(KNOWN_HEADING_ALIASES)) {
    if (compact === alias || compact.startsWith(`${alias} `)) return slot
  }
  const digest = createHash("sha256").update(compact, "utf8").digest("hex").slice(0, 12)
  return `h_${digest}` as HeadingSlotId
}

export function classifyNumberingToken(raw: string): NumberingStyle {
  const t = raw.trim()
  if (/^\d+\.$/.test(t)) return "decimal_section"
  if (/^\d+\.\d+\.?$/.test(t)) return "decimal_subsection"
  if (/^\([a-z]\)$/i.test(t)) return "paren_lower_alpha"
  if (/^\([ivxlc]+\)$/i.test(t)) return "paren_lower_roman"
  if (/^[IVXLC]+\.$/.test(t)) return "roman_upper"
  return "other"
}

export function classifyOpeningLine(line: string): OpeningSlot {
  const lower = line.toLowerCase()
  if (/\bhigh court\b|\bin the\b.+\bat\b/.test(lower)) return "court_caption"
  if (/\bvs\.?\b|\bversus\b|\bcma\b|\bcrl\.?/.test(lower)) return "case_reference"
  if (/^dear |^honorable|^your honour|^my lord/.test(lower)) return "salutation"
  if (/^\d+\./.test(line.trim())) return "numbered_section"
  return "neutral"
}

export function classifyClosingLine(line: string): ClosingSlot {
  const lower = line.toLowerCase()
  if (/respectfully submitted|yours faithfully|yours truly/.test(lower)) return "respectful_submitted"
  if (/\bprayer\b|may it please|it is prayed/.test(lower)) return "prayer"
  if (/verified|solemn affirmation|affidavit/.test(lower)) return "verification"
  if (/\d{1,2}\/\d{1,2}\/\d{2,4}|dated/.test(lower)) return "dated_block"
  return "neutral"
}

export function parseOpeningSlot(value: unknown): OpeningSlot | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string") return null
  return (OPENING_SLOTS as readonly string[]).includes(value) ? (value as OpeningSlot) : null
}

export function parseClosingSlot(value: unknown): ClosingSlot | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string") return null
  return (CLOSING_SLOTS as readonly string[]).includes(value) ? (value as ClosingSlot) : null
}