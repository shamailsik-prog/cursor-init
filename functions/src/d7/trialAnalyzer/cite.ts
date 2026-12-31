/**
 * Source citations for the Trial Case Analyzer.
 * Cite a page only when the lawyer supplied or confirmed that page; otherwise
 * cite the line number and say the page is unknown.
 */
import { PAGE_UNKNOWN, type TrialSourceKind, type TrialSourceRef } from "./types"

export function citeSource(opts: {
  kind: TrialSourceKind
  id: string
  title: string
  line: number
  confirmedPage: number | null
  citedAs?: "transcription"
}): TrialSourceRef {
  const pageUnknown = opts.confirmedPage === null
  const page = pageUnknown ? null : opts.confirmedPage
  const locator = pageUnknown ? `line ${opts.line}, ${PAGE_UNKNOWN}` : `page ${page}`
  const label = opts.citedAs === "transcription" ? "transcription" : opts.kind
  return {
    kind: opts.kind,
    id: opts.id,
    title: opts.title,
    page,
    line: opts.line,
    pageUnknown,
    citation: `${opts.title} (${label} ${opts.id}, ${locator})`,
    ...(opts.citedAs === "transcription" ? { citedAs: "transcription" as const } : {}),
  }
}
