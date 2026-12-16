import { inflateRawSync } from "node:zlib"

const LOCAL_HEADER = 0x04034b50
const PREVIEW_CHARS = 20_000

/**
 * Plain text of a DOCX `word/document.xml`, or null when the bytes are not a
 * readable Office Open XML package. The original bytes are not rewritten.
 */
export function docxPlainText(bytes: Buffer): string | null {
  const xml = zipEntry(bytes, "word/document.xml")
  if (!xml) return null
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (!text) return null
  return text.length > PREVIEW_CHARS ? text.slice(0, PREVIEW_CHARS) : text
}

function zipEntry(bytes: Buffer, name: string): string | null {
  let offset = 0
  while (offset + 30 <= bytes.length) {
    if (bytes.readUInt32LE(offset) !== LOCAL_HEADER) return null
    const method = bytes.readUInt16LE(offset + 8)
    const compressed = bytes.readUInt32LE(offset + 18)
    const nameLen = bytes.readUInt16LE(offset + 26)
    const extraLen = bytes.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLen + extraLen
    const dataEnd = dataStart + compressed
    if (dataEnd > bytes.length) return null
    const entryName = bytes.subarray(nameStart, nameStart + nameLen).toString("utf8")
    if (entryName === name) {
      const payload = bytes.subarray(dataStart, dataEnd)
      if (method === 0) return payload.toString("utf8")
      if (method === 8) {
        try {
          return inflateRawSync(payload).toString("utf8")
        } catch {
          return null
        }
      }
      return null
    }
    offset = dataEnd
  }
  return null
}
