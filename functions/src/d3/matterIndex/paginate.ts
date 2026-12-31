/**
 * Module 17 Auto-Clerk Virtual Indexer: annexure labels and continuous page ranges.
 * Pure helpers. No store writes.
 */
import type { Classification } from "@/platform/p1/types"
import { wrapPdfLines } from "../../d4/contractMaker/exportBinary"

/** Matches `PDF_LINES_PER_PAGE` in the Contract Maker PDF writer. */
export const INDEX_PDF_LINES_PER_PAGE = 50

export type IndexKind = "document" | "draft"

export type PaginateItem = {
  kind: IndexKind
  id: string
  title: string
  pageCount: number
  estimated: boolean
  confirmed: boolean
  classification: Classification
  vaultHref: string | null
}

export type IndexRow = PaginateItem & {
  annexure: string
  startPage: number
  endPage: number
  blankBefore: number
}

export function annexureLabel(index: number): string {
  if (!Number.isInteger(index) || index < 0) throw new Error("annexure index")
  let n = index
  let label = ""
  do {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return `Annexure ${label}`
}

export function estimatePagesFromText(title: string, body: string): number {
  const wrapped = wrapPdfLines(`${title}\n\n${body}`)
  return Math.max(1, Math.ceil(wrapped.length / INDEX_PDF_LINES_PER_PAGE))
}

export function paginateBundle(
  items: PaginateItem[],
  opts: { oddAnnexureStart: boolean; startPage?: number }
): { rows: IndexRow[]; totalPages: number; incomplete: boolean } {
  let next = opts.startPage ?? 1
  if (!Number.isInteger(next) || next < 1) throw new Error("startPage")
  const rows: IndexRow[] = []
  let incomplete = items.length === 0
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (!Number.isInteger(item.pageCount) || item.pageCount < 1) throw new Error("pageCount")
    if (item.estimated || !item.confirmed) incomplete = true
    let blankBefore = 0
    if (opts.oddAnnexureStart && next % 2 === 0) {
      blankBefore = 1
      next += 1
    }
    const startPage = next
    const endPage = startPage + item.pageCount - 1
    rows.push({ ...item, annexure: annexureLabel(i), startPage, endPage, blankBefore })
    next = endPage + 1
  }
  return { rows, totalPages: rows.length === 0 ? 0 : next - 1, incomplete }
}

export function renderIndexBody(input: {
  matterId: string
  classification: Classification
  status: "working" | "final"
  oddAnnexureStart: boolean
  rows: IndexRow[]
  totalPages: number
}): string {
  const lines = [
    `Matter index for ${input.matterId}`,
    `Classification: ${input.classification}`,
    `Status: ${input.status}`,
    input.status === "final" ? "Page counts confirmed by the lawyer." : "Working index: estimated pages are marked and this sheet is not labelled final.",
    input.oddAnnexureStart ? "Odd-page annexure starts: blank pages inserted where needed." : "Odd-page annexure starts: off.",
    "Download only. Not a filing and not sent to any court.",
    "",
    "Annexure | Title | Pages | Link",
  ]
  for (const row of input.rows) {
    if (row.blankBefore > 0) lines.push(`(blank page ${row.startPage - 1})`)
    const pages = row.startPage === row.endPage ? `${row.startPage}` : `${row.startPage}-${row.endPage}`
    const mark = row.estimated || !row.confirmed ? " [estimated]" : ""
    const link = row.vaultHref ?? ""
    lines.push(`${row.annexure} | ${row.title} | ${pages}${mark} | ${link}`)
  }
  lines.push("")
  lines.push(`Total pages: ${input.totalPages}`)
  return lines.join("\n")
}
