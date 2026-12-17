"use client"

import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { getFunction, getNext, postFunction, readCode, type LawyerCall } from "@/app/practice/calls"
import { MatterNav } from "@/app/practice/matter-nav"
import { OcrPanel } from "@/app/practice/ocr-panel"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type VaultItem = {
  documentId: string
  mimeType: string
  byteSize: number
  title: string
  filename: string
  labels: string[]
  viewerKind: string
}

type VaultVersion = {
  version: number
  versionId: string | null
  kind: string
  mimeType: string
  note: string
}

type VaultRecord = {
  documentId: string
  mimeType: string
  viewerKind: string
  byteSize: number
  contentHash: string
  classification: string
  title: string
  filename: string
  labels: string[]
  versions: VaultVersion[]
  latestVersion: number
  versionsCursor: number | null
  shares: { granteeId: string }[]
  history: { action: string; actorId: string; decision: string }[]
  textPreview: string | null
}

function kindOf(mime: string): "pdf" | "image" | "docx" | "text" | "other" {
  if (mime === "application/pdf") return "pdf"
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx"
  if (mime === "text/plain" || mime === "application/json") return "text"
  if (mime.startsWith("image/")) return "image"
  return "other"
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null
}

function asItems(body: unknown): VaultItem[] {
  const record = asRecord(body)
  const items = record?.items
  if (!Array.isArray(items)) return []
  return items.flatMap((item) => {
    const row = asRecord(item)
    if (!row || typeof row.documentId !== "string") return []
    return [
      {
        documentId: row.documentId,
        mimeType: typeof row.mimeType === "string" ? row.mimeType : "",
        byteSize: typeof row.byteSize === "number" ? row.byteSize : 0,
        title: typeof row.title === "string" ? row.title : "",
        filename: typeof row.filename === "string" ? row.filename : "",
        labels: Array.isArray(row.labels) ? row.labels.filter((label) => typeof label === "string") : [],
        viewerKind: typeof row.viewerKind === "string" ? row.viewerKind : "other",
      },
    ]
  })
}

function asVaultRecord(body: unknown): VaultRecord | null {
  const record = asRecord(body)
  const document = asRecord(record?.document)
  if (!record || !document || typeof document.documentId !== "string") return null
  const versions = Array.isArray(record.versions)
    ? record.versions.flatMap((item) => {
        const row = asRecord(item)
        if (!row || typeof row.version !== "number") return []
        return [
          {
            version: row.version,
            versionId: typeof row.versionId === "string" ? row.versionId : null,
            kind: typeof row.kind === "string" ? row.kind : "",
            mimeType: typeof row.mimeType === "string" ? row.mimeType : "",
            note: typeof row.note === "string" ? row.note : "",
          },
        ]
      })
    : []
  const shares = Array.isArray(record.shares)
    ? record.shares.flatMap((item) => {
        const row = asRecord(item)
        return row && typeof row.granteeId === "string" ? [{ granteeId: row.granteeId }] : []
      })
    : []
  const history = Array.isArray(record.history)
    ? record.history.flatMap((item) => {
        const row = asRecord(item)
        return row && typeof row.action === "string"
          ? [{ action: row.action, actorId: typeof row.actorId === "string" ? row.actorId : "", decision: typeof row.decision === "string" ? row.decision : "" }]
          : []
      })
    : []
  return {
    documentId: document.documentId,
    mimeType: typeof document.mimeType === "string" ? document.mimeType : "",
    viewerKind: typeof record.viewerKind === "string" ? record.viewerKind : "other",
    byteSize: typeof document.byteSize === "number" ? document.byteSize : 0,
    contentHash: typeof document.contentHash === "string" ? document.contentHash : "",
    classification: typeof document.classification === "string" ? document.classification : "",
    title: typeof record.title === "string" ? record.title : "",
    filename: typeof record.filename === "string" ? record.filename : "",
    labels: Array.isArray(record.labels) ? record.labels.filter((label) => typeof label === "string") : [],
    versions,
    latestVersion: typeof record.latestVersion === "number" ? record.latestVersion : 1,
    versionsCursor: typeof record.versionsCursor === "number" ? record.versionsCursor : null,
    shares,
    history,
    textPreview: typeof record.textPreview === "string" ? record.textPreview : null,
  }
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export default function VaultPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [items, setItems] = useState<VaultItem[]>([])
  const [record, setRecord] = useState<VaultRecord | null>(null)
  const [versionId, setVersionId] = useState<string | null>(null)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [streamText, setStreamText] = useState("")
  const [streamType, setStreamType] = useState("")
  const [note, setNote] = useState("")
  const [labels, setLabels] = useState("")
  const [title, setTitle] = useState("")
  const [filename, setFilename] = useState("")
  const [granteeId, setGranteeId] = useState("")
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    void getFunction(auth, "/api/d3/vault/listMatterDocuments", { matterId }).then((result) => {
      if (cancelled) return
      setCall(result)
      if (result.ok) setItems(asItems(result.body))
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, auth, matterId])

  useEffect(() => {
    if (!record) return
    let cancelled = false
    let currentUrl: string | null = null
    const query = new URLSearchParams({
      userId: auth.uid,
      actorId: auth.uid,
      firmId: auth.firmId,
      docId: record.documentId,
      stream: "true",
    })
    if (versionId) query.set("versionId", versionId)
    void getNext(auth, `/api/d1/documents?${query.toString()}`).then((result) => {
      if (cancelled) return
      const body = asRecord(result.body)
      const encoded = typeof body?.contentBase64 === "string" ? body.contentBase64 : ""
      const type = typeof body?.mimeType === "string" ? body.mimeType : ""
      const preview = typeof body?.textPreview === "string" ? body.textPreview : ""
      if (!result.ok || encoded === "" || body?.storagePath !== undefined) {
        setStreamText("")
        setStreamType("")
        setBlobUrl(null)
        setCall(result.ok ? { ok: false, status: result.status, body: { error: { code: "stream_refused" } } } : result)
        return
      }
      const binary = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
      setStreamType(type)
      const blob = new Blob([binary], { type: type || "application/octet-stream" })
      currentUrl = URL.createObjectURL(blob)
      setBlobUrl(currentUrl)
      if (type.startsWith("text/") || type === "application/json") setStreamText(new TextDecoder().decode(binary))
      else setStreamText(preview)
    })
    return () => {
      cancelled = true
      if (currentUrl) URL.revokeObjectURL(currentUrl)
    }
  }, [record, versionId, auth])

  async function openDocument(documentId: string) {
    setBusy(true)
    setVersionId(null)
    const result = await getFunction(auth, "/api/d3/vault/getVaultRecord", { documentId })
    setCall(result)
    const next = result.ok ? asVaultRecord(result.body) : null
    setRecord(next)
    setLabels(next?.labels.join(", ") ?? "")
    setTitle(next?.title ?? "")
    setFilename(next?.filename ?? "")
    setBusy(false)
  }

  async function reload(documentId: string) {
    const result = await getFunction(auth, "/api/d3/vault/getVaultRecord", { documentId })
    setCall(result)
    if (result.ok) setRecord(asVaultRecord(result.body))
    const listed = await getFunction(auth, "/api/d3/vault/listMatterDocuments", { matterId })
    if (listed.ok) setItems(asItems(listed.body))
  }

  async function saveText(event: FormEvent) {
    event.preventDefault()
    if (!record) return
    setBusy(true)
    const contentBase64 = btoa(unescape(encodeURIComponent(note)))
    const result = await postFunction(auth, "/api/d3/vault/saveVersion", {
      documentId: record.documentId,
      expectedVersion: record.latestVersion,
      contentBase64,
      mimeType: "text/plain",
      kind: "edit",
      note: "text version",
    })
    setCall(result)
    if (result.ok) {
      setNote("")
      await reload(record.documentId)
    }
    setBusy(false)
  }

  async function saveFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!record) return
    const input = event.currentTarget.elements.namedItem("versionFile")
    const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined
    if (!file) return
    setBusy(true)
    const result = await postFunction(auth, "/api/d3/vault/saveVersion", {
      documentId: record.documentId,
      expectedVersion: record.latestVersion,
      contentBase64: await fileToBase64(file),
      mimeType: file.type || "application/octet-stream",
      kind: "edit",
    })
    setCall(result)
    if (result.ok) await reload(record.documentId)
    setBusy(false)
  }

  async function saveAnnotation(event: FormEvent) {
    event.preventDefault()
    if (!record) return
    setBusy(true)
    const contentBase64 = btoa(unescape(encodeURIComponent(JSON.stringify({ note }))))
    const result = await postFunction(auth, "/api/d3/vault/saveVersion", {
      documentId: record.documentId,
      expectedVersion: record.latestVersion,
      contentBase64,
      mimeType: "application/json",
      kind: "annotation",
      note: "annotation",
    })
    setCall(result)
    if (result.ok) {
      setNote("")
      await reload(record.documentId)
    }
    setBusy(false)
  }

  async function saveLabels(event: FormEvent) {
    event.preventDefault()
    if (!record) return
    setBusy(true)
    const parsed = labels
      .split(",")
      .map((label) => label.trim())
      .filter((label) => label !== "")
    const result = await postFunction(auth, "/api/d3/vault/setDocumentLabels", {
      documentId: record.documentId,
      labels: parsed,
      title,
      filename,
    })
    setCall(result)
    if (result.ok) await reload(record.documentId)
    setBusy(false)
  }

  async function share(event: FormEvent) {
    event.preventDefault()
    if (!record) return
    setBusy(true)
    const result = await postFunction(auth, "/api/d3/vault/shareDocument", {
      documentId: record.documentId,
      granteeId: granteeId.trim(),
    })
    setCall(result)
    if (result.ok) await reload(record.documentId)
    setBusy(false)
  }

  async function revoke(grantee: string) {
    if (!record) return
    setBusy(true)
    const result = await postFunction(auth, "/api/d3/vault/revokeShare", {
      documentId: record.documentId,
      granteeId: grantee,
    })
    setCall(result)
    if (result.ok) await reload(record.documentId)
    setBusy(false)
  }

  async function olderVersions() {
    if (!record?.versionsCursor) return
    setBusy(true)
    const result = await getFunction(auth, "/api/d3/vault/getVaultRecord", {
      documentId: record.documentId,
      versionsCursor: String(record.versionsCursor),
    })
    setCall(result)
    const next = result.ok ? asVaultRecord(result.body) : null
    if (next) {
      setRecord({
        ...record,
        versions: [...record.versions, ...next.versions.filter((version) => version.kind !== "original")],
        versionsCursor: next.versionsCursor,
      })
    }
    setBusy(false)
  }

  const selected = record?.versions.find((version) => (versionId ? version.versionId === versionId : version.kind === "original"))
  const kind = kindOf(streamType || selected?.mimeType || record?.mimeType || "")
  const showingText = kind === "text" || kind === "docx"
  const previewText = streamText || (versionId ? "" : record?.textPreview || "")

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Vault</h1>
      <p className="text-sm">
        Files for this matter. A new version is a new object. The original upload is left as it was. Sharing stays inside the firm.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {signedIn ? <OcrPanel auth={auth} matterId={matterId} documentId={record?.documentId} /> : null}
      <ul className="flex flex-col gap-2" data-testid="vault-list">
        {items.map((item) => (
          <li key={item.documentId}>
            <button className="text-left text-sm underline" type="button" onClick={() => void openDocument(item.documentId)}>
              {item.filename || item.title || item.documentId}
            </button>
            <span className="text-sm"> {item.mimeType}</span>
          </li>
        ))}
      </ul>
      {record ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg">{record.filename || record.title || record.documentId}</h2>
          <p className="text-sm" data-testid="vault-meta">
            {record.classification} · {record.byteSize} bytes · {record.labels.join(", ") || "no labels"} · {record.contentHash.slice(0, 12)}
          </p>
          {kind === "pdf" && blobUrl ? (
            <iframe
              className="h-96 w-full border"
              data-testid="vault-viewer"
              title="Document"
              src={blobUrl}
              sandbox=""
            />
          ) : null}
          {kind === "image" && blobUrl ? <img className="max-h-96" data-testid="vault-viewer" alt="" src={blobUrl} /> : null}
          {showingText ? (
            <pre className="max-h-96 overflow-auto border p-3 text-sm" data-testid="vault-viewer">
              {previewText}
            </pre>
          ) : null}
          {kind === "other" ? (
            <p className="text-sm" data-testid="vault-viewer">
              This file has no embedded preview.
            </p>
          ) : null}
          {blobUrl ? (
            <Button
              type="button"
              onClick={() => {
                window.open(blobUrl, "_blank", "noopener,noreferrer")
              }}
            >
              Open in a new window
            </Button>
          ) : null}
          <div data-testid="vault-versions" className="flex flex-wrap gap-2">
            {record.versions.map((version) => (
              <Button
                key={`${version.version}-${version.kind}`}
                type="button"
                onClick={() => setVersionId(version.versionId)}
              >
                {version.kind === "original" ? "Original" : `Version ${version.version}`}
              </Button>
            ))}
            {record.versionsCursor ? (
              <Button type="button" disabled={busy} onClick={() => void olderVersions()}>
                Older versions
              </Button>
            ) : null}
          </div>
          <form className="flex flex-col gap-2" onSubmit={(event) => void saveText(event)}>
            <label className="flex flex-col gap-1 text-sm">
              New version text
              <textarea className="min-h-24 border p-2" value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
            <Button type="submit" disabled={busy || note.trim() === ""}>
              Save new version
            </Button>
          </form>
          <form className="flex flex-col gap-2" onSubmit={(event) => void saveFile(event)}>
            <label className="flex flex-col gap-1 text-sm">
              New file version
              <input name="versionFile" type="file" />
            </label>
            <Button type="submit" disabled={busy}>
              Save file as new version
            </Button>
          </form>
          {kind === "pdf" || kind === "image" ? (
            <form onSubmit={(event) => void saveAnnotation(event)}>
              <Button type="submit" disabled={busy || note.trim() === ""}>
                Save note as annotation version
              </Button>
            </form>
          ) : null}
          <form className="flex flex-col gap-2" onSubmit={(event) => void saveLabels(event)}>
            <label className="flex flex-col gap-1 text-sm">
              Title
              <input className="h-8 border px-2" value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Filename
              <input className="h-8 border px-2" value={filename} onChange={(event) => setFilename(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Labels
              <input className="h-8 border px-2" value={labels} onChange={(event) => setLabels(event.target.value)} />
            </label>
            <Button type="submit" disabled={busy}>
              Save labels
            </Button>
          </form>
          <form className="flex flex-col gap-2" onSubmit={(event) => void share(event)}>
            <label className="flex flex-col gap-1 text-sm">
              Firm user id
              <input
                className="h-8 border px-2"
                data-testid="share-user"
                value={granteeId}
                onChange={(event) => setGranteeId(event.target.value)}
              />
            </label>
            <Button type="submit" disabled={busy || granteeId.trim() === ""}>
              Share in firm
            </Button>
          </form>
          <ul data-testid="vault-shares" className="text-sm">
            {record.shares.map((shareRow) => (
              <li key={shareRow.granteeId}>
                {shareRow.granteeId}{" "}
                <button className="underline" type="button" disabled={busy} onClick={() => void revoke(shareRow.granteeId)}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
          <ul data-testid="vault-history" className="text-sm">
            {record.history.map((entry, index) => (
              <li key={`${entry.action}-${index}`}>
                {entry.action} {entry.decision} {entry.actorId}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {call && !call.ok ? <p className="text-sm">Request failed ({readCode(call.body)}).</p> : null}
    </main>
  )
}
