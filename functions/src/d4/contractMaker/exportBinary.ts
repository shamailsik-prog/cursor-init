/**
 * Deterministic DOCX (OOXML) and PDF writers for Module 25 export.
 * No third-party library: a ZIP of XML for DOCX, a multi-page PDF 1.4 for PDF.
 * The HTTP router returns JSON, so callers receive bytes as base64.
 */

import { deflateRawSync } from "node:zlib"

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n)
  return b
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}

function zipStore(files: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8")
    const compressed = deflateRawSync(file.data)
    const crc = crc32(file.data)
    const local = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      u16(20),
      u16(0),
      u16(8),
      u16(0),
      u16(0),
      u32(crc),
      u32(compressed.length),
      u32(file.data.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ])
    const central = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x01, 0x02]),
      u16(20),
      u16(20),
      u16(0),
      u16(8),
      u16(0),
      u16(0),
      u32(crc),
      u32(compressed.length),
      u32(file.data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ])
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralDir = Buffer.concat(centrals)
  const eocd = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(centralDir.length),
    u32(offset),
    u16(0),
  ])
  return Buffer.concat([...locals, centralDir, eocd])
}

function xmlEscape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
}

function docxParagraphs(text: string): string {
  const lines = text.split(/\r?\n/)
  return lines
    .map((line) => {
      const body = xmlEscape(line)
      return `<w:p><w:pPr><w:jc w:val="both"/><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${body}</w:t></w:r></w:p>`
    })
    .join("")
}

/** OOXML document as bytes. A4, Times New Roman 12pt, 1.5 line spacing, justified. */
export function buildDocx(title: string, body: string): Buffer {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
${docxParagraphs(title)}
${docxParagraphs(body)}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`
  return zipStore([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
    { name: "word/document.xml", data: Buffer.from(document, "utf8") },
  ])
}

function pdfEscape(text: string): string {
  return text
    .replaceAll("\u2014", "--")
    .replaceAll("\u2013", "-")
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)")
}

/** Times-Roman 12pt on A4 with 50pt side margins; keep whole words when possible. */
export const PDF_WRAP_WIDTH = 90
const PDF_LINES_PER_PAGE = 50
const PDF_LEADING = 14
const PDF_START_Y = 800

export function wrapPdfLines(text: string, width = PDF_WRAP_WIDTH): string[] {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (raw.length === 0) {
      out.push("")
      continue
    }
    let rest = raw
    while (rest.length > width) {
      let cut = rest.lastIndexOf(" ", width)
      if (cut < 1) cut = width
      out.push(rest.slice(0, cut))
      rest = rest.slice(cut).replace(/^\s+/, "")
    }
    out.push(rest)
  }
  return out
}

function pdfPageStream(lines: readonly string[]): string {
  const ops: string[] = ["BT", "/F1 12 Tf", `${PDF_LEADING} TL`, `50 ${PDF_START_Y} Td`]
  for (const [i, line] of lines.entries()) {
    if (i > 0) ops.push("T*")
    ops.push(`(${pdfEscape(line)}) Tj`)
  }
  ops.push("ET")
  return ops.join("\n")
}

/**
 * Multi-page PDF 1.4 (A4, Times-Roman 12pt). Source newlines are kept; long
 * lines wrap. Every input character is written — no silent truncation.
 */
export function buildPdf(title: string, body: string): Buffer {
  const wrapped = wrapPdfLines(`${title}\n\n${body}`)
  const pages: string[][] = []
  for (let i = 0; i < wrapped.length; i += PDF_LINES_PER_PAGE) pages.push(wrapped.slice(i, i + PDF_LINES_PER_PAGE))
  if (pages.length === 0) pages.push([""])

  const pageCount = pages.length
  const pageObjNums = pages.map((_, i) => 4 + i * 2)
  const contentObjNums = pages.map((_, i) => 5 + i * 2)
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ")
  const objects: string[] = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pageCount} >> endobj`,
    "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >> endobj",
  ]
  for (let i = 0; i < pageCount; i++) {
    const stream = pdfPageStream(pages[i]!)
    objects.push(
      `${pageObjNums[i]} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentObjNums[i]} 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj`
    )
    objects.push(`${contentObjNums[i]} 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream endobj`)
  }

  let offset = "%PDF-1.4\n".length
  const offsets = [0]
  const chunks = ["%PDF-1.4\n"]
  for (const obj of objects) {
    offsets.push(offset)
    const piece = obj + "\n"
    chunks.push(piece)
    offset += Buffer.byteLength(piece, "utf8")
  }
  const size = objects.length + 1
  const xrefLines = ["xref", `0 ${size}`, "0000000000 65535 f "]
  for (let i = 1; i < size; i++) xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `)
  const xref = xrefLines.join("\n") + "\n"
  const trailer = `trailer << /Size ${size} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`
  return Buffer.from(chunks.join("") + xref + trailer, "utf8")
}

export type ExportFormat = "docx" | "pdf"

export function exportBytes(format: ExportFormat, title: string, body: string): { bytes: Buffer; mediaType: string; extension: string } {
  if (format === "docx") {
    return {
      bytes: buildDocx(title, body),
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      extension: "docx",
    }
  }
  return { bytes: buildPdf(title, body), mediaType: "application/pdf", extension: "pdf" }
}
