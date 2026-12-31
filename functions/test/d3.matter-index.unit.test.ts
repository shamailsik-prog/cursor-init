import { describe, expect, it } from "vitest"
import { wrapPdfLines } from "../src/d4/contractMaker/exportBinary"
import {
  INDEX_PDF_LINES_PER_PAGE,
  annexureLabel,
  estimatePagesFromText,
  paginateBundle,
  renderIndexBody,
  type PaginateItem,
} from "../src/d3/matterIndex/paginate"

const item = (id: string, pageCount: number, extra: Partial<PaginateItem> = {}): PaginateItem => ({
  kind: "document",
  id,
  title: id,
  pageCount,
  estimated: false,
  confirmed: true,
  classification: "internal",
  vaultHref: `/practice/matters/m1/vault?documentId=${id}`,
  ...extra,
})

describe("Module 17 paginateBundle", () => {
  it("labels annexures A then B and assigns continuous page ranges", () => {
    expect(annexureLabel(0)).toBe("Annexure A")
    expect(annexureLabel(1)).toBe("Annexure B")
    expect(annexureLabel(25)).toBe("Annexure Z")
    expect(annexureLabel(26)).toBe("Annexure AA")
    const paged = paginateBundle([item("doc-a", 2), item("doc-b", 3)], { oddAnnexureStart: false })
    expect(paged.rows.map((row) => [row.annexure, row.startPage, row.endPage, row.blankBefore])).toEqual([
      ["Annexure A", 1, 2, 0],
      ["Annexure B", 3, 5, 0],
    ])
    expect(paged.totalPages).toBe(5)
    expect(paged.incomplete).toBe(false)
  })

  it("inserts a blank page so the next annexure starts on an odd page", () => {
    const paged = paginateBundle([item("doc-a", 1), item("doc-b", 2)], { oddAnnexureStart: true })
    expect(paged.rows[0]).toMatchObject({ annexure: "Annexure A", startPage: 1, endPage: 1, blankBefore: 0 })
    expect(paged.rows[1]).toMatchObject({ annexure: "Annexure B", startPage: 3, endPage: 4, blankBefore: 1 })
    expect(paged.totalPages).toBe(4)
  })

  it("marks the bundle incomplete when any page count is estimated or unconfirmed", () => {
    const estimated = paginateBundle([item("doc-a", 1, { estimated: true, confirmed: false })], { oddAnnexureStart: false })
    expect(estimated.incomplete).toBe(true)
    const unconfirmed = paginateBundle([item("doc-a", 2, { estimated: false, confirmed: false })], { oddAnnexureStart: false })
    expect(unconfirmed.incomplete).toBe(true)
    expect(paginateBundle([], { oddAnnexureStart: false }).incomplete).toBe(true)
  })

  it("estimates draft pages from wrapPdfLines at 50 lines per page", () => {
    const body = Array.from({ length: 51 }, (_, i) => `Line ${i + 1}`).join("\n")
    const wrapped = wrapPdfLines(`Title\n\n${body}`)
    expect(estimatePagesFromText("Title", body)).toBe(Math.max(1, Math.ceil(wrapped.length / INDEX_PDF_LINES_PER_PAGE)))
    expect(estimatePagesFromText("Title", body)).toBeGreaterThan(1)
    expect(estimatePagesFromText("Short", "One line.")).toBe(1)
  })

  it("renders estimated marks and download-only wording", () => {
    const paged = paginateBundle([item("doc-a", 1, { estimated: true, confirmed: false, title: "Plaint" })], {
      oddAnnexureStart: false,
    })
    const body = renderIndexBody({
      matterId: "matter-1",
      classification: "confidential",
      status: "working",
      oddAnnexureStart: false,
      rows: paged.rows,
      totalPages: paged.totalPages,
    })
    expect(body).toContain("Matter index for matter-1")
    expect(body).toContain("Classification: confidential")
    expect(body).toContain("Status: working")
    expect(body).toContain("Annexure A | Plaint | 1 [estimated] | /practice/matters/m1/vault?documentId=doc-a")
    expect(body).toContain("Download only. Not a filing and not sent to any court.")
    expect(body).not.toContain("Status: final")
  })
})
