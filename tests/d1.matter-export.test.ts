import { createHash } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { exportMatterViaFunctions } from "@/lib/console/functions-client"
import { readMatterDocument } from "@/platform/d1/matterDocument"
import {
  exportCanonicalJson,
  isRetiredDocumentRow,
  matterExportRoleAllowed,
  parseMatterExportRequest,
  projectExportMatter,
  readExportPackage,
  renderMatterExport,
  selectExportDocuments,
  type MatterExportDocument,
} from "@/platform/d1/matterExport"
import { PROVIDER_KEY_ENV_NAMES, providerKeysPresent } from "@/platform/p1/providerKeyGuard"

/**
 * E2E-API-004: the export compiler, the golden digest, and the typed client helper.
 * No emulator. Provider key variables are cleared and never printed.
 */

const GOLDEN_JSON =
  '{"documents":[{"byteSize":12,"classification":"confidential","contentHash":"hash-live-a","documentId":"doc-a","isImmutable":true,"mimeType":"application/pdf","objectBytesStatus":"available","objectVersion":1,"sourceChannel":"web","uploadedBy":"user-a"},{"byteSize":12,"classification":"internal","contentHash":"hash-live-b","documentId":"doc-b","isImmutable":true,"mimeType":"application/pdf","objectBytesStatus":"available","objectVersion":1,"sourceChannel":"web","uploadedBy":"user-a"}],"filingPackage":null,"hashAlg":"sha256","kind":"record","matter":{"caseNumber":null,"caseNumberStatus":"pending","classification":"internal","clientId":"client-a","conflictCheckId":null,"courtId":"SHC","createdBy":"user-a","firmId":"firm-a","matterId":"matter-a","matterNo":"NHS/2026/0001","stage":"pre_filing","status":"live","title":"Recovery suit"},"schema":"sikander.matter-export.v1"}'

const GOLDEN_HASH = "9eba5aeb3b00b7719cf275e7dc144cb82ef89d2ca50755efd9c1218f35d3c958"

const matterRaw = {
  firmId: "firm-a",
  clientId: "client-a",
  title: "Recovery suit",
  classification: "internal" as const,
  matterNo: "NHS/2026/0001",
  stage: "pre_filing" as const,
  status: "live" as const,
  courtId: "SHC",
  caseNumber: null,
  caseNumberStatus: "pending" as const,
  conflictCheckId: null,
  createdBy: "user-a",
}

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      firmId: "firm-a",
      matterId: "matter-a",
      contentHash: `hash-${id}`,
      sourceChannel: "web",
      classification: "internal",
      storagePath: `fs://firm-a/documents/${id}/v1`,
      isImmutable: true,
      byteSize: 12,
      mimeType: "application/pdf",
      objectVersion: 1,
      uploadedBy: "user-a",
      objectBytesStatus: "available",
      ...over,
    },
  }
}

beforeAll(() => {
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
  expect(providerKeysPresent()).toEqual([])
})

describe("matter export compiler", () => {
  it("freezes the golden record: canonical JSON and an independent sha256", () => {
    const matter = projectExportMatter("matter-a", readMatterDocument(matterRaw)!)
    const selected = selectExportDocuments(
      [
        row("doc-b", { contentHash: "hash-live-b", classification: "internal" }),
        row("doc-a", { contentHash: "hash-live-a", classification: "confidential" }),
        row("doc-gone", { contentHash: "hash-deleted-row", deleted: true }),
        row("doc-tomb", { contentHash: "hash-tombstoned-row", tombstoned: true }),
        row("doc-status", { contentHash: "hash-status-deleted", status: "deleted" }),
        row("doc-at", { contentHash: "hash-deleted-at", deletedAt: "2026-01-01T00:00:00.000Z" }),
        row("doc-pr", { contentHash: "hash-privileged-restricted", classification: "privileged-restricted" }),
        { id: "doc-broken-retired", data: { deleted: true } },
      ],
      { firmId: "firm-a", matterId: "matter-a", clearance: "confidential" }
    )
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    const body = renderMatterExport({ kind: "record", matter, documents: selected.documents, filingPackage: null })
    const { contentHash, ...payload } = body
    expect(exportCanonicalJson(payload)).toBe(GOLDEN_JSON)
    expect(contentHash).toBe(GOLDEN_HASH)
    expect(createHash("sha256").update(GOLDEN_JSON, "utf8").digest("hex")).toBe(GOLDEN_HASH)
    expect(JSON.stringify(body)).not.toContain("hash-deleted-row")
    expect(JSON.stringify(body)).not.toContain("hash-tombstoned-row")
    expect(JSON.stringify(body)).not.toContain("hash-privileged-restricted")
    expect(JSON.stringify(body)).not.toContain("storagePath")
    expect(JSON.stringify(body)).not.toContain("exportedAt")
  })

  it("hashes the same bytes when document order and object key order change", () => {
    const matter = projectExportMatter("matter-a", readMatterDocument({ ...matterRaw, title: matterRaw.title })!)
    const documents: MatterExportDocument[] = [
      {
        documentId: "doc-b",
        classification: "internal",
        contentHash: "hash-live-b",
        sourceChannel: "web",
        mimeType: "application/pdf",
        byteSize: 12,
        objectVersion: 1,
        isImmutable: true,
        objectBytesStatus: "available",
        uploadedBy: "user-a",
      },
      {
        documentId: "doc-a",
        classification: "confidential",
        contentHash: "hash-live-a",
        sourceChannel: "web",
        mimeType: "application/pdf",
        byteSize: 12,
        objectVersion: 1,
        isImmutable: true,
        objectBytesStatus: "available",
        uploadedBy: "user-a",
      },
    ]
    const first = renderMatterExport({ kind: "record", matter, documents, filingPackage: null })
    const second = renderMatterExport({ kind: "record", matter, documents: [...documents].reverse(), filingPackage: null })
    expect(first.contentHash).toBe(GOLDEN_HASH)
    expect(second.contentHash).toBe(first.contentHash)
    expect(exportCanonicalJson({ b: 1, a: 2 })).toBe(exportCanonicalJson({ a: 2, b: 1 }))
  })

  it("omits retired rows, drops rows above clearance, and refuses a live malformed row", () => {
    expect(isRetiredDocumentRow({ status: "tombstoned" })).toBe(true)
    expect(isRetiredDocumentRow({ deletedAt: null })).toBe(false)
    const above = selectExportDocuments([row("doc-pr", { classification: "privileged" })], {
      firmId: "firm-a",
      matterId: "matter-a",
      clearance: "internal",
    })
    expect(above.ok && above.documents).toEqual([])
    const broken = selectExportDocuments([{ id: "doc-bad", data: { firmId: "firm-a", matterId: "matter-a" } }], {
      firmId: "firm-a",
      matterId: "matter-a",
      clearance: "privileged-restricted",
    })
    expect(broken).toEqual({ ok: false, status: 409, code: "document_malformed" })
    const foreign = selectExportDocuments([row("doc-x", { firmId: "firm-b" })], {
      firmId: "firm-a",
      matterId: "matter-a",
      clearance: "privileged-restricted",
    })
    expect(foreign).toEqual({ ok: false, status: 409, code: "document_malformed" })
  })

  it("refuses a package by firm before clearance, and by clearance before a bad field", () => {
    const scope = { firmId: "firm-a", matterId: "matter-a", clearance: "internal" as const }
    expect(readExportPackage("pkg-missing", null, scope)).toEqual({ ok: false, status: 404, code: "not_found" })
    expect(
      readExportPackage("pkg-foreign", { firmId: "firm-b", matterId: "matter-a", classification: "privileged-restricted" }, scope)
    ).toEqual({ ok: false, status: 404, code: "not_found" })
    expect(
      readExportPackage("pkg-other-matter", { firmId: "firm-a", matterId: "matter-b", classification: "internal" }, scope)
    ).toEqual({ ok: false, status: 404, code: "not_found" })
    expect(
      readExportPackage(
        "pkg-high",
        { firmId: "firm-a", matterId: "matter-a", classification: "privileged-restricted" },
        scope
      )
    ).toEqual({ ok: false, status: 403, code: "clearance" })
    expect(
      readExportPackage("pkg-bad", { firmId: "firm-a", matterId: "matter-a", classification: "internal" }, scope)
    ).toEqual({ ok: false, status: 409, code: "package_malformed" })
    const ok = readExportPackage(
      "pkg-ok",
      {
        firmId: "firm-a",
        matterId: "matter-a",
        draftId: "draft-a",
        classification: "internal",
        status: "approved",
        citationStatus: "OK",
        temporalAllOk: true,
        draftBodySha256: "abc",
        citedRefs: ["z", "a"],
      },
      scope
    )
    expect(ok.ok && ok.filingPackage.citedRefs).toEqual(["a", "z"])
  })

  it("allows partner, associate and clerk, and refuses intern, client and accounts", () => {
    for (const role of ["partner", "associate", "clerk"]) expect(matterExportRoleAllowed(role)).toBe(true)
    for (const role of ["intern", "client", "accounts"]) expect(matterExportRoleAllowed(role)).toBe(false)
    expect(parseMatterExportRequest({})).toEqual({ ok: false, status: 400, code: "invalid_query" })
    expect(parseMatterExportRequest({ matterId: "matter-a", kind: "nope" })).toEqual({
      ok: false,
      status: 400,
      code: "invalid_query",
    })
    expect(parseMatterExportRequest({ matterId: "matter-a", kind: "package" })).toEqual({
      ok: false,
      status: 400,
      code: "invalid_query",
    })
    expect(parseMatterExportRequest({ matterId: "../x", kind: "record" })).toEqual({
      ok: false,
      status: 400,
      code: "invalid_query",
    })
  })
})

describe("exportMatterViaFunctions", () => {
  it("POSTs the matter and kind to the vault route with the firm header, not the body", async () => {
    const prev = process.env.SIKANDER_FUNCTIONS_API_BASE_URL
    process.env.SIKANDER_FUNCTIONS_API_BASE_URL = "http://127.0.0.1:9"
    let captured: { url?: string; init?: RequestInit } = {}
    try {
      const result = await exportMatterViaFunctions(
        { idToken: "synthetic-token", firmId: "firm-a" },
        { matterId: "matter-a", kind: "package", packageId: "pkg-a" },
        async (url, init) => {
          captured = { url, init }
          return new Response(JSON.stringify({ schema: "sikander.matter-export.v1", contentHash: GOLDEN_HASH }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
      )
      expect(result.ok).toBe(true)
      expect(result.status).toBe(200)
      expect(captured.url).toBe("http://127.0.0.1:9/api/d3/vault/generateExport")
      expect(captured.init?.method).toBe("POST")
      const headers = captured.init?.headers as Headers
      expect(headers.get("Authorization")).toBe("Bearer synthetic-token")
      expect(headers.get("X-Firm-Id")).toBe("firm-a")
      expect(headers.get("Idempotency-Key")).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      )
      expect(JSON.parse(String(captured.init?.body))).toEqual({
        matterId: "matter-a",
        kind: "package",
        packageId: "pkg-a",
      })
    } finally {
      if (prev === undefined) delete process.env.SIKANDER_FUNCTIONS_API_BASE_URL
      else process.env.SIKANDER_FUNCTIONS_API_BASE_URL = prev
    }
  })
})
