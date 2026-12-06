"use client"

import { useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { newIdempotencyKey } from "@/lib/console/idempotency"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getNext, postFunction, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"
import { DOCUMENT_CONTENT_HASH_ALG } from "@/platform/d1/documentContentHashAlg"
import { documentBytesMarker, downloadName, exportManifestMarker, mimeTypeOf } from "@/app/practice/outcome"

type ExportDocument = { documentId?: string; objectBytesStatus?: string; byteSize?: number; contentHash?: string }
type ExportBody = {
  schema?: string
  kind?: string
  contentHash?: string
  documents?: ExportDocument[]
  matter?: { matterId?: string }
}

function saveBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function ExportPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [kind, setKind] = useState<"record" | "package">("record")
  const [packageId, setPackageId] = useState("")
  const [idempotencyKey, setIdempotencyKey] = useState("")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [byteCalls, setByteCalls] = useState<Record<string, LawyerCall>>({})
  const [busy, setBusy] = useState(false)

  const manifestMarker = call ? exportManifestMarker(call.body) : null
  const manifest = manifestMarker && call?.body && typeof call.body === "object" ? (call.body as ExportBody) : null
  const documents = manifest?.documents ?? []

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    setByteCalls({})
    const key = await newIdempotencyKey()
    setIdempotencyKey(key)
    const body: Record<string, unknown> = { matterId, kind }
    if (kind === "package") body.packageId = packageId.trim()
    const result = await postFunction(auth, "/api/d3/vault/generateExport", body, key)
    setCall(result)
    if (exportManifestMarker(result.body)) {
      saveBlob(
        `matter-${matterId}-export.json`,
        new Blob([JSON.stringify(result.body, null, 2)], { type: "application/json" })
      )
    }
    setBusy(false)
  }

  async function downloadBytes(documentId: string) {
    const query = new URLSearchParams({
      userId: auth.uid,
      actorId: auth.uid,
      firmId: auth.firmId,
      docId: documentId,
      includeContent: "true",
    })
    const result = await getNext(auth, `/api/d1/documents?${query.toString()}`)
    setByteCalls((current) => ({ ...current, [documentId]: result }))
    if (!documentBytesMarker(result.body)) return
    const contentBase64 = (result.body as { contentBase64: string }).contentBase64
    const mimeType = mimeTypeOf(result.body)
    const binary = atob(contentBase64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    saveBlob(downloadName(documentId, mimeType), new Blob([bytes], { type: mimeType || "application/octet-stream" }))
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Matter export</h1>
      <p className="text-sm">
        The export manifest records document metadata. Each document contentHash is sha256 of the firm id followed by
        the file bytes (<span data-testid="export-document-hash-alg">{DOCUMENT_CONTENT_HASH_ALG}</span>). The manifest
        contentHash is sha256 of the canonical JSON with that field left out. Document bytes stay a separate
        clearance-scoped read; they are not inside the export JSON.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Export kind
          <select
            className="h-8 border px-2"
            value={kind}
            onChange={(event) => setKind(event.target.value === "package" ? "package" : "record")}
          >
            <option value="record">record</option>
            <option value="package">package</option>
          </select>
        </label>
        {kind === "package" ? (
          <label className="flex flex-col gap-1 text-sm">
            Package id
            <Input value={packageId} onChange={(event) => setPackageId(event.target.value)} required />
          </label>
        ) : null}
        <Button type="submit" disabled={!signedIn || busy}>
          {kind === "record" ? "Export matter record" : "Export filing package"}
        </Button>
      </form>
      {idempotencyKey ? (
        <p className="text-sm">
          Idempotency key <span data-testid="export-idempotency-key">{idempotencyKey}</span>
        </p>
      ) : null}
      {call ? (
        <ApiOutcome
          step="generateExport"
          status={call.status}
          body={call.body}
          identifier={exportManifestMarker(call.body)}
        />
      ) : null}
      {manifest?.schema ? (
        <p className="text-sm">
          Schema <span data-testid="export-schema">{manifest.schema}</span>
        </p>
      ) : null}
      {manifest?.contentHash ? (
        <p className="text-sm">
          Content hash <span data-testid="export-content-hash">{manifest.contentHash}</span>
        </p>
      ) : null}
      {documents.length > 0 ? (
        <ul className="flex flex-col gap-3 text-sm">
          {documents.map((document) => {
            const documentId = document.documentId ?? ""
            const byteCall = byteCalls[documentId]
            return (
              <li key={documentId || document.contentHash} className="flex flex-col gap-2 border p-3">
                <p>
                  {documentId} · {document.objectBytesStatus ?? "unknown"} · {document.byteSize ?? 0} bytes
                </p>
                <Button type="button" disabled={!signedIn || documentId === ""} onClick={() => void downloadBytes(documentId)}>
                  Download document bytes
                </Button>
                {byteCall ? (
                  <ApiOutcome
                    step="document-bytes"
                    status={byteCall.status}
                    body={byteCall.body}
                    identifier={documentBytesMarker(byteCall.body)}
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </main>
  )
}
