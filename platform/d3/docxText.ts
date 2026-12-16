import { inflateRawSync } from "node:zlib"

const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const EOCD = 0x06054b50
/** Download and record previews stop here, and the tag scan never walks past a small multiple of it. */
export const VAULT_PREVIEW_CHARS = 20_000
const PREVIEW_SCAN = VAULT_PREVIEW_CHARS * 4
/** About 4 MB. One entry and the package as a whole both stop here. */
const MAX_OUTPUT = 4 * 1024 * 1024
const MAX_ENTRIES = 128
const MAX_RATIO = 100

export type DocxPackage = "docx" | "bomb" | "other"

/**
 * DOCX or a zip that must not be inflated. Identification uses the end-of-central-directory
 * record and the central directory only. A package whose declared sizes, ratio, or entry count
 * exceed the cap is a bomb and is not decompressed.
 */
export function inspectDocx(bytes: Buffer): DocxPackage {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== LOCAL_HEADER) return "other"
  const eocd = findEocd(bytes)
  if (eocd === null) return "bomb"
  const entries = bytes.readUInt16LE(eocd + 10)
  const cdSize = bytes.readUInt32LE(eocd + 12)
  const cdOffset = bytes.readUInt32LE(eocd + 16)
  if (entries > MAX_ENTRIES || cdOffset > bytes.length || cdOffset + cdSize > bytes.length) return "bomb"
  let offset = cdOffset
  const end = cdOffset + cdSize
  let seen = 0
  let total = 0
  let hasDocument = false
  while (seen < entries) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== CENTRAL_HEADER) return "bomb"
    const method = bytes.readUInt16LE(offset + 10)
    const compressed = bytes.readUInt32LE(offset + 20)
    const declared = bytes.readUInt32LE(offset + 24)
    const nameLen = bytes.readUInt16LE(offset + 28)
    const extraLen = bytes.readUInt16LE(offset + 30)
    const commentLen = bytes.readUInt16LE(offset + 32)
    const nameStart = offset + 46
    const next = nameStart + nameLen + extraLen + commentLen
    if (next > end) return "bomb"
    const name = bytes.subarray(nameStart, nameStart + nameLen).toString("utf8")
    if (declared > MAX_OUTPUT || compressed > MAX_OUTPUT || declared === 0xffffffff || compressed === 0xffffffff) {
      return "bomb"
    }
    if (compressed > 0 && declared > compressed * MAX_RATIO && declared > 64 * 1024) return "bomb"
    if (method !== 0 && method !== 8) return "bomb"
    total += declared
    if (total > MAX_OUTPUT) return "bomb"
    if (name === "word/document.xml") hasDocument = true
    seen += 1
    offset = next
  }
  return hasDocument ? "docx" : "other"
}

/**
 * Plain text of a DOCX `word/document.xml`, or null when the bytes are not a readable package.
 * Inflation stops at the cap. The original bytes are not rewritten.
 */
export function docxPlainText(bytes: Buffer): string | null {
  if (inspectDocx(bytes) !== "docx") return null
  const xml = zipEntry(bytes, "word/document.xml")
  if (!xml) return null
  // Truncate before the scan. A long run of `<` with no `>` is linear in this prefix, not in the package.
  const text = documentXmlText(xml.length > PREVIEW_SCAN ? xml.slice(0, PREVIEW_SCAN) : xml)
  const collapsed = collapseBlankLines(text).trim()
  if (!collapsed) return null
  return collapsed.length > VAULT_PREVIEW_CHARS ? collapsed.slice(0, VAULT_PREVIEW_CHARS) : collapsed
}

/** One forward pass over tags. No backtracking expression over the package. */
function documentXmlText(xml: string): string {
  let i = 0
  let inText = false
  let count = 0
  const parts: string[] = []
  while (i < xml.length && count < VAULT_PREVIEW_CHARS) {
    if (xml.charCodeAt(i) !== 60) {
      if (inText) {
        parts.push(xml[i] ?? "")
        count += 1
      }
      i += 1
      continue
    }
    const close = xml.indexOf(">", i + 1)
    if (close < 0) break
    const raw = xml.slice(i + 1, close)
    const closing = raw.startsWith("/")
    const body = closing ? raw.slice(1) : raw
    let name = ""
    for (let c = 0; c < body.length && c < 64; c += 1) {
      const code = body.charCodeAt(c)
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 47) break
      name += body[c] ?? ""
    }
    if (name === "w:t") inText = !closing && !raw.endsWith("/")
    else if (closing && name === "w:p") {
      parts.push("\n")
      count += 1
    }
    i = close + 1
  }
  return parts.join("")
}

function collapseBlankLines(value: string): string {
  let out = ""
  let breaks = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch !== "\n") {
      breaks = 0
      out += ch
      continue
    }
    breaks += 1
    if (breaks <= 2) out += ch
  }
  return out
}

function findEocd(bytes: Buffer): number | null {
  const min = Math.max(0, bytes.length - 22 - 0xffff)
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes.readUInt32LE(i) === EOCD) return i
  }
  return null
}

function zipEntry(bytes: Buffer, name: string): string | null {
  const eocd = findEocd(bytes)
  if (eocd === null) return null
  const entries = bytes.readUInt16LE(eocd + 10)
  let offset = bytes.readUInt32LE(eocd + 16)
  for (let seen = 0; seen < entries; seen += 1) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== CENTRAL_HEADER) return null
    const method = bytes.readUInt16LE(offset + 10)
    const compressed = bytes.readUInt32LE(offset + 20)
    const declared = bytes.readUInt32LE(offset + 24)
    const nameLen = bytes.readUInt16LE(offset + 28)
    const extraLen = bytes.readUInt16LE(offset + 30)
    const commentLen = bytes.readUInt16LE(offset + 32)
    const localOffset = bytes.readUInt32LE(offset + 42)
    const nameStart = offset + 46
    const entryName = bytes.subarray(nameStart, nameStart + nameLen).toString("utf8")
    offset = nameStart + nameLen + extraLen + commentLen
    if (entryName !== name) continue
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== LOCAL_HEADER) return null
    const localName = bytes.readUInt16LE(localOffset + 26)
    const localExtra = bytes.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localName + localExtra
    const dataEnd = dataStart + compressed
    if (dataEnd > bytes.length) return null
    const payload = bytes.subarray(dataStart, dataEnd)
    if (method === 0) {
      if (payload.length > MAX_OUTPUT) return null
      return payload.toString("utf8")
    }
    const inflated = inflateCapped(payload, Math.min(declared || MAX_OUTPUT, MAX_OUTPUT))
    return inflated ? inflated.toString("utf8") : null
  }
  return null
}

/**
 * Inflate with a hard output cap. zlib refuses the buffer as soon as the cap is reached,
 * so a lying central-directory size cannot expand to the rest of the entry.
 */
function inflateCapped(payload: Buffer, cap: number): Buffer | null {
  if (cap <= 0 || cap > MAX_OUTPUT) return null
  try {
    return inflateRawSync(payload, { maxOutputLength: cap })
  } catch {
    return null
  }
}
