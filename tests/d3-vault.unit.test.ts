import { deflateRawSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"
import { GET, POST } from "@/app/api/d1/documents/route"
import { docxPlainText } from "@/platform/d3/docxText"
import { classifyVaultBytes, clearedForLabel, parseVaultLabels, safeContentType, versionBelongsToDocument } from "@/platform/d3/vaultModel"
import { resetDocumentObjectStoreForTests } from "@/platform/documents/documentObjectStore"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"

afterEach(() => {
  vi.unstubAllEnvs()
  resetRuntimeStoreForTests()
  resetDocumentObjectStoreForTests()
})

function docx(xml: string): Buffer {
  const name = Buffer.from("word/document.xml")
  const data = deflateRawSync(Buffer.from(xml))
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(8, 8)
  header.writeUInt32LE(data.length, 18)
  header.writeUInt16LE(name.length, 26)
  return Buffer.concat([header, name, data])
}

describe("vault helpers", () => {
  it("reads DOCX paragraph text and keeps the package bytes unread as a rewrite", () => {
    const bytes = docx("<w:document><w:p><w:r><w:t>Hello vault</w:t></w:r></w:p></w:document>")
    expect(docxPlainText(bytes)).toContain("Hello vault")
    expect(classifyVaultBytes(bytes, "application/octet-stream")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    expect(classifyVaultBytes(Buffer.from("%PDF-1.4\n"), "text/plain")).toBe("application/pdf")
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
    expect(versionBelongsToDocument("other_2", "doc_1")).toBe(false)
    expect(clearedForLabel("internal", "internal")).toBe(true)
    expect(clearedForLabel("internal", "privileged")).toBe(false)
    expect(clearedForLabel("privileged-restricted", "privileged")).toBe(true)
    expect(clearedForLabel("privileged-restricted", "not-a-label")).toBe(false)
    expect(clearedForLabel("privileged-restricted", undefined)).toBe(false)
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
    expect(store.audit.some((row) => row.action === "vault.view" && row.target === `documents/${docId}`)).toBe(true)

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
