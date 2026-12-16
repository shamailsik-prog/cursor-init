import { deflateRawSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"
import { GET, POST } from "@/app/api/d1/documents/route"
import { docxPlainText, inspectDocx } from "@/platform/d3/docxText"
import {
  acceptedVaultVersion,
  classifyVaultBytes,
  clearedForLabel,
  inlineVersionFits,
  parseVaultLabels,
  safeContentType,
  versionBelongsToDocument,
  versionStorageId,
} from "@/platform/d3/vaultModel"
import { resetDocumentObjectStoreForTests } from "@/platform/documents/documentObjectStore"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"

afterEach(() => {
  vi.unstubAllEnvs()
  resetRuntimeStoreForTests()
  resetDocumentObjectStoreForTests()
})

function zip(entries: { name: string; data: Buffer; method: number; declared?: number }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const compressed = entry.method === 0 ? entry.data : deflateRawSync(entry.data)
    const declared = entry.declared ?? entry.data.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.method, 8)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(declared, 22)
    local.writeUInt16LE(name.length, 26)
    const localBytes = Buffer.concat([local, name, compressed])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(entry.method, 10)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(declared, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(localBytes)
    centrals.push(Buffer.concat([central, name]))
    offset += localBytes.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

function docx(xml: string): Buffer {
  const data = Buffer.from(xml)
  return zip([{ name: "word/document.xml", data, method: 8 }])
}

describe("vault helpers", () => {
  it("reads DOCX paragraph text and keeps the package bytes unread as a rewrite", () => {
    const bytes = docx("<w:document><w:p><w:r><w:t>Hello vault</w:t></w:r></w:p></w:document>")
    expect(docxPlainText(bytes)).toContain("Hello vault")
    expect(classifyVaultBytes(bytes)).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    expect(classifyVaultBytes(Buffer.from("%PDF-1.4\n"))).toBe("application/pdf")
    expect(classifyVaultBytes(Buffer.from("hello vault"))).toBe("text/plain")
    expect(classifyVaultBytes(Buffer.from([0, 1, 2, 3, 4]))).toBeNull()
    expect(safeContentType("text/plain\r\nX-Injected: 1")).toBe("application/octet-stream")
  })

  it("accepts a short label and refuses a path or a duplicate", () => {
    expect(parseVaultLabels({ labels: ["Exhibit 1"], title: "Memo", filename: "memo.txt" })).toEqual({
      ok: true,
      labels: ["Exhibit 1"],
      title: "Memo",
      filename: "memo.txt",
    })
    expect(parseVaultLabels({ labels: ["a/b"], title: "", filename: "" }).ok).toBe(false)
    expect(parseVaultLabels({ labels: ["same", "same"], title: "", filename: "" }).ok).toBe(false)
    expect(parseVaultLabels({ labels: ["ok"], title: "x", filename: "../secret" }).ok).toBe(false)
    expect(versionBelongsToDocument("doc_1_2", "doc_1")).toBe(true)
    expect(versionBelongsToDocument("a_b_2", "a")).toBe(false)
    expect(versionBelongsToDocument("other_2", "doc_1")).toBe(false)
    const hash = "a".repeat(64)
    expect(versionStorageId("matter-a", hash)).not.toBe(versionStorageId("matter-b", hash))
    expect(acceptedVaultVersion(
      { firmId: "firm", vaultAuthority: "server", matterId: "matter", classification: "internal" },
      "firm",
      "matter"
    )).toBe(true)
    expect(acceptedVaultVersion(
      { firmId: "firm", matterId: "matter", classification: "internal" },
      "firm",
      "matter"
    )).toBe(false)
    expect(acceptedVaultVersion(
      { firmId: "firm", vaultAuthority: "client", matterId: "matter", classification: "internal" },
      "firm",
      "matter"
    )).toBe(false)
    expect(clearedForLabel("internal", "internal")).toBe(true)
    expect(clearedForLabel("internal", "privileged")).toBe(false)
    expect(clearedForLabel("privileged-restricted", "privileged")).toBe(true)
    expect(clearedForLabel("privileged-restricted", "not-a-label")).toBe(false)
    expect(clearedForLabel("privileged-restricted", undefined)).toBe(false)
    expect(inlineVersionFits(1024)).toBe(true)
    expect(inlineVersionFits(790 * 1024)).toBe(false)
    expect(inlineVersionFits(900 * 1024)).toBe(false)
  })

  it("rejects a zip bomb from the central directory and aborts a lying inflate", () => {
    const declared = zip([
      {
        name: "word/document.xml",
        data: Buffer.from("x"),
        method: 0,
        declared: 256 * 1024 * 1024,
      },
    ])
    expect(declared.length).toBeLessThan(256 * 1024)
    expect(inspectDocx(declared)).toBe("bomb")
    expect(docxPlainText(declared)).toBeNull()

    const ratio = zip([
      {
        name: "word/document.xml",
        data: Buffer.alloc(16, 0x41),
        method: 0,
        declared: 200 * 1024,
      },
    ])
    expect(inspectDocx(ratio)).toBe("bomb")

    const expanded = Buffer.alloc(5 * 1024 * 1024, 0x41)
    const lying = zip([{ name: "word/document.xml", data: expanded, method: 8, declared: 1024 }])
    expect(lying.length).toBeLessThan(64 * 1024)
    expect(inspectDocx(lying)).toBe("docx")
    expect(docxPlainText(lying)).toBeNull()

    const many = zip(
      Array.from({ length: 129 }, (_, index) => ({
        name: index === 0 ? "word/document.xml" : `word/extra-${index}.xml`,
        data: Buffer.from("a"),
        method: 0 as const,
      }))
    )
    expect(inspectDocx(many)).toBe("bomb")
  })

  it("decodes entities and keeps tab and break marks", () => {
    const xml = [
      "<w:document><w:body><w:p><w:r>",
      "<w:t>A &amp; B &lt;b&gt; A B</w:t>",
      "<w:tab/>",
      "<w:t>C</w:t>",
      "<w:br/>",
      "<w:t>D</w:t>",
      "<w:cr/>",
      "<w:t>E</w:t>",
      "</w:r></w:p></w:body></w:document>",
    ].join("")
    expect(docxPlainText(docx(xml))).toBe("A & B <b> A B\tC\nD\nE")
    expect(docxPlainText(docx("<w:p><w:t>&#38; &#x3C;</w:t></w:p>"))).toBe("& <")
  })

  it("reads a megabyte of angle brackets in under 100ms", () => {
    const xml = "<".repeat(1024 * 1024)
    const bytes = zip([{ name: "word/document.xml", data: Buffer.from(xml), method: 0 }])
    expect(inspectDocx(bytes)).toBe("docx")
    const started = Date.now()
    expect(docxPlainText(bytes)).toBeNull()
    expect(Date.now() - started).toBeLessThan(100)
  })
})

describe("document byte stream", () => {
  it("returns the original bytes with a private cache and writes a view audit", async () => {
    const store = getRuntimeStore()
    const matter = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "Vault stream matter",
      courtId: "SHC",
      classification: "internal",
    })
    addMember(store, matter.id, "partner_a", "firmA")
    const original = Buffer.from("%PDF-1.4 synthetic vault stream\n", "utf8")
    const ingest = await POST(
      new Request("http://127.0.0.1/api/d1/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "11111111-1111-4111-8111-111111111111" },
        body: JSON.stringify({
          action: "ingest",
          actorId: "partner_a",
          firmId: "firmA",
          matterId: matter.id,
          contentBase64: original.toString("base64"),
          sourceChannel: "web",
          classification: "internal",
          mimeType: "application/pdf",
        }),
      })
    )
    expect(ingest.status).toBe(200)
    const ingested = (await ingest.json()) as { result: { doc: { id: string } } }
    const docId = ingested.result.doc.id
    const streamed = await GET(
      new Request(`http://127.0.0.1/api/d1/documents?userId=partner_a&docId=${docId}&stream=true`)
    )
    expect(streamed.status).toBe(200)
    expect(streamed.headers.get("content-type")).toContain("application/json")
    expect(streamed.headers.get("cache-control")).toBe("private, no-store")
    expect(streamed.headers.get("location")).toBeNull()
    const streamedJson = (await streamed.json()) as { contentBase64: string; mimeType: string }
    expect(streamedJson.mimeType).toBe("application/pdf")
    expect(JSON.stringify(streamedJson)).not.toContain("storagePath")
    expect(Buffer.from(streamedJson.contentBase64, "base64").equals(original)).toBe(true)
    expect(
      store.audit.some((row) => {
        const occurredAt = (row as { occurredAt?: unknown }).occurredAt
        return row.action === "vault.view" && row.target === `documents/${docId}` && typeof occurredAt === "number"
      })
    ).toBe(true)

    const sameFirm = await GET(
      new Request(`http://127.0.0.1/api/d1/documents?userId=clerk_a&docId=${docId}&stream=true`)
    )
    expect(sameFirm.status).toBe(404)
    expect(await sameFirm.json()).toEqual({ error: "unknown document" })

    const json = await GET(
      new Request(`http://127.0.0.1/api/d1/documents?userId=partner_a&docId=${docId}&includeContent=true`)
    )
    expect(json.status).toBe(200)
    expect(json.headers.get("content-type")).toContain("application/json")

    const otherFirm = await GET(
      new Request(`http://127.0.0.1/api/d1/documents?userId=partner_b&docId=${docId}&stream=true`)
    )
    expect(otherFirm.status).toBe(404)
    const denied = await otherFirm.json()
    expect(JSON.stringify(denied)).not.toContain("storagePath")
    expect(JSON.stringify(denied)).not.toContain("firmA")
  })
})
