/**
 * Per-document bytes. An intern is refused (F-D2-01). A deleted document and a document
 * of a deleted or tombstoned matter answer 404, the same body as an unknown id.
 */
import { randomUUID } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { GET, POST } from "@/app/api/d1/documents/route"
import { resetDocumentObjectStoreForTests } from "@/platform/documents/documentObjectStore"
import { getRuntimeStore, resetRuntimeStoreForTests } from "@/platform/spine/runtimeStore"
import { addMember, createMatter } from "@/services/d1-2/matters"

const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const
for (const name of PROVIDER_KEYS) delete process.env[name]

afterEach(() => {
  delete process.env.SIKANDER_DOCUMENT_OBJECT_ROOT
  resetRuntimeStoreForTests()
  resetDocumentObjectStoreForTests()
})

function post(body: unknown) {
  return POST(
    new Request("http://127.0.0.1/api/d1/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: JSON.stringify(body),
    })
  )
}

function getBytes(docId: string, userId: string, includeContent = true) {
  const content = includeContent ? "&includeContent=true" : ""
  return GET(new Request(`http://127.0.0.1/api/d1/documents?userId=${userId}&docId=${docId}${content}`))
}

function seed() {
  delete process.env.SIKANDER_DOCUMENT_OBJECT_ROOT
  const store = getRuntimeStore()
  const matter = createMatter(store, {
    firmId: "firmA",
    clientId: "client_a",
    title: "bytes matter",
    courtId: "SHC",
    classification: "internal",
  })
  addMember(store, matter.id, "partner_a", "firmA")
  addMember(store, matter.id, "associate_a", "firmA")
  store.users.set("intern_a", {
    id: "intern_a",
    firmId: "firmA",
    role: "intern",
    clearanceLevel: "privileged-restricted",
    active: true,
  })
  addMember(store, matter.id, "intern_a", "firmA")
  return matter.id
}

async function ingest(matterId: string) {
  const res = await post({
    action: "ingest",
    actorId: "partner_a",
    firmId: "firmA",
    matterId,
    contentBase64: Buffer.from("%PDF-1.4 retired-bytes\n", "utf8").toString("base64"),
    sourceChannel: "web",
    classification: "internal",
    mimeType: "application/pdf",
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { result: { doc: { id: string } } }
  return body.result.doc.id
}

describe("per-document bytes refuse an intern and a gone document", () => {
  it("an intern member is denied and a cleared associate still receives the bytes", async () => {
    const matterId = seed()
    const docId = await ingest(matterId)
    const intern = await getBytes(docId, "intern_a")
    expect(intern.status).toBe(403)
    expect(await intern.json()).toEqual({ error: "document access denied" })
    const associate = await getBytes(docId, "associate_a")
    expect(associate.status).toBe(200)
    const body = (await associate.json()) as { contentBase64: string }
    expect(Buffer.from(body.contentBase64, "base64").toString("utf8")).toContain("retired-bytes")
  })

  it("a deleted document is 404 with or without includeContent", async () => {
    const matterId = seed()
    const docId = await ingest(matterId)
    const store = getRuntimeStore()
    const row = store.documents.get(docId)
    if (!row) throw new Error("ingested document missing")
    store.documents.set(docId, { ...row, deleted: true } as typeof row)
    const withBytes = await getBytes(docId, "partner_a")
    expect(withBytes.status).toBe(404)
    expect(await withBytes.json()).toEqual({ error: "unknown document" })
    const withoutBytes = await getBytes(docId, "partner_a", false)
    expect(withoutBytes.status).toBe(404)
    expect(await withoutBytes.json()).toEqual({ error: "unknown document" })
  })

  it("a document of a missing, deleted or tombstoned matter is 404 and a live matter still serves bytes", async () => {
    const store = getRuntimeStore()
    const goneId = seed()
    const missingDoc = await ingest(goneId)
    store.matters.delete(goneId)
    const missing = await getBytes(missingDoc, "partner_a")
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: "unknown document" })

    const deletedId = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "deleted matter",
      courtId: "SHC",
      classification: "internal",
    }).id
    addMember(store, deletedId, "partner_a", "firmA")
    const deletedDoc = await ingest(deletedId)
    const deletedMatter = store.matters.get(deletedId)
    if (!deletedMatter) throw new Error("deleted matter missing")
    Object.assign(deletedMatter, { deleted: true })
    const deleted = await getBytes(deletedDoc, "partner_a")
    expect(deleted.status).toBe(404)
    expect(await deleted.json()).toEqual({ error: "unknown document" })

    const tombId = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "tombstoned matter",
      courtId: "SHC",
      classification: "internal",
    }).id
    addMember(store, tombId, "partner_a", "firmA")
    const tombDoc = await ingest(tombId)
    const tombMatter = store.matters.get(tombId)
    if (!tombMatter) throw new Error("tombstoned matter missing")
    Object.assign(tombMatter, { tombstoned: true })
    const tomb = await getBytes(tombDoc, "partner_a")
    expect(tomb.status).toBe(404)
    expect(await tomb.json()).toEqual({ error: "unknown document" })

    const liveId = createMatter(store, {
      firmId: "firmA",
      clientId: "client_a",
      title: "live matter",
      courtId: "SHC",
      classification: "internal",
    }).id
    addMember(store, liveId, "partner_a", "firmA")
    const liveDoc = await ingest(liveId)
    const live = await getBytes(liveDoc, "partner_a")
    expect(live.status).toBe(200)
  })
})
