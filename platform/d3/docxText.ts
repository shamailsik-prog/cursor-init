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
  const push = (value: string) => {
    if (!value || count >= VAULT_PREVIEW_CHARS) return
    const room = VAULT_PREVIEW_CHARS - count
    const slice = value.length > room ? value.slice(0, room) : value
    parts.push(slice)
    count += slice.length
  }
  while (i < xml.length && count < VAULT_PREVIEW_CHARS) {
    const code = xml.charCodeAt(i)
    if (code === 60) {
      const close = xml.indexOf(">", i + 1)
      if (close < 0) break
      const raw = xml.slice(i + 1, close)
      const closing = raw.startsWith("/")
      const body = closing ? raw.slice(1) : raw
      let name = ""
      for (let c = 0; c < body.length && c < 64; c += 1) {
        const ch = body.charCodeAt(c)
        if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47) break
        name += body[c] ?? ""
      }
      if (name === "w:t") inText = !closing && !raw.endsWith("/")
      else if (!closing && name === "w:tab") push("\t")
      else if (!closing && (name === "w:br" || name === "w:cr")) push("\n")
      else if (closing && name === "w:p") push("\n")
      i = close + 1
      continue
    }
    if (inText && code === 38) {
      const entity = readEntity(xml, i)
      if (entity) {
        push(entity.value)
        i = entity.next
        continue
      }
    }
    if (inText) push(xml[i] ?? "")
    i += 1
  }
  return parts.join("")
}

/** Named and numeric character references. The scan stops after a short body, so a run of '&' stays linear. */
function readEntity(xml: string, start: number): { value: string; next: number } | null {
  const limit = Math.min(xml.length, start + 12)
  let end = start + 1
  while (end < limit && xml.charCodeAt(end) !== 59) end += 1
  if (end >= limit || xml.charCodeAt(end) !== 59) return null
  const body = xml.slice(start + 1, end)
  let value: string | null = null
  if (body === "amp") value = "&"
  else if (body === "lt") value = "<"
  else if (body === "gt") value = ">"
  else if (body === "quot") value = '"'
  else if (body === "apos") value = "'"
  else if (body.startsWith("#")) value = numericEntity(body)
  if (value === null) return null
  return { value, next: end + 1 }
}

function numericEntity(body: string): string | null {
  const hex = body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88
  const digits = hex ? body.slice(2) : body.slice(1)
  if (!digits || digits.length > 6) return null
  for (let i = 0; i < digits.length; i += 1) {
    const code = digits.charCodeAt(i)
    const ok = hex
      ? (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
      : code >= 48 && code <= 57
    if (!ok) return null
  }
  const point = Number.parseInt(digits, hex ? 16 : 10)
  if (!Number.isInteger(point) || point < 0 || point > 0x10ffff) return null
  if (point >= 0xd800 && point <= 0xdfff) return null
  return String.fromCodePoint(point)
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
