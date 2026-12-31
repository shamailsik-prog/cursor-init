/**
 * Full-document DOCX text for L11.1 critique.
 * The vault preview helper stops at 20,000 characters; critique must not treat that prefix as the source.
 * Packages that cannot be read in full are rejected. No URL fetch (OR-4).
 */
import { inflateRawSync } from "node:zlib"
import { inspectDocx } from "@/platform/d3/docxText"
import { MAX_SOURCE_CHARS } from "./types"

const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const EOCD = 0x06054b50
const MAX_OUTPUT = 4 * 1024 * 1024

export type DocxCritiqueExtract = { text: string; truncated: boolean }

export function docxCritiqueText(bytes: Buffer): DocxCritiqueExtract | null {
  if (inspectDocx(bytes) !== "docx") return null
  const xml = zipEntry(bytes, "word/document.xml")
  if (xml === null) return null
  const extracted = documentXmlText(xml)
  const collapsed = collapseBlankLines(extracted.text).trim()
  if (!collapsed) return null
  if (extracted.truncated || collapsed.length > MAX_SOURCE_CHARS) {
    return { text: collapsed.slice(0, MAX_SOURCE_CHARS), truncated: true }
  }
  return { text: collapsed, truncated: false }
}

function documentXmlText(xml: string): { text: string; truncated: boolean } {
  let i = 0
  let inText = false
  let count = 0
  let truncated = false
  const parts: string[] = []
  const push = (value: string) => {
    if (!value || truncated) return
    if (count >= MAX_SOURCE_CHARS) {
      truncated = true
      return
    }
    const room = MAX_SOURCE_CHARS - count
    if (value.length > room) {
      parts.push(value.slice(0, room))
      count += room
      truncated = true
      return
    }
    parts.push(value)
    count += value.length
  }
  while (i < xml.length) {
    const code = xml.charCodeAt(i)
    if (code === 60) {
      const close = xml.indexOf(">", i + 1)
      if (close < 0) return { text: parts.join(""), truncated: true }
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
  return { text: parts.join(""), truncated }
}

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

function inflateCapped(payload: Buffer, cap: number): Buffer | null {
  if (cap <= 0 || cap > MAX_OUTPUT) return null
  try {
    return inflateRawSync(payload, { maxOutputLength: cap })
  } catch {
    return null
  }
}
