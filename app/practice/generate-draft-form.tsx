"use client"

import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerAuth, type LawyerCall } from "@/app/practice/calls"
import { draftIdOf } from "@/app/practice/outcome"

const FAMILIES: Array<{ id: string; label: string }> = [
  { id: "plaint", label: "Plaint" },
  { id: "written_statement", label: "Written statement" },
  { id: "bail_application", label: "Bail application" },
  { id: "application_cpc", label: "Application under CPC" },
  { id: "application_crpc", label: "Application under CrPC" },
  { id: "legal_notice", label: "Legal notice" },
  { id: "reply", label: "Reply" },
  { id: "affidavit", label: "Affidavit" },
  { id: "memo", label: "Memo" },
]

type FamilyOption = { id: string; label: string }

type SourceList = {
  families?: FamilyOption[]
  facts?: { title?: string; parties?: string[] }
  documents?: Array<{ documentId: string; title?: string; filename?: string }>
  statutePins?: Array<{ pinId: string; sectionNumber?: string; locator?: string }>
}

export type GeneratedDraft = {
  draftId: string
  version: number
  title: string
  body: string
  requiresHumanReview: true
  neverAutoFiled: true
}

function parsePins(text: string): Array<{ citation: string; locator: string }> {
  const pins: Array<{ citation: string; locator: string }> = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (line === "") continue
    const bar = line.indexOf("|")
    if (bar < 1) continue
    const citation = line.slice(0, bar).trim()
    const locator = line.slice(bar + 1).trim()
    if (citation !== "" && locator !== "") pins.push({ citation, locator })
  }
  return pins
}

export function GenerateDraftForm({
  auth,
  matterId,
  signedIn,
  draftId,
  baseVersion,
  onGenerated,
}: {
  auth: LawyerAuth
  matterId: string
  signedIn: boolean
  draftId?: string
  baseVersion?: number | null
  onGenerated?: (generated: GeneratedDraft) => void
}) {
  const [family, setFamily] = useState("memo")
  const [families, setFamilies] = useState<FamilyOption[]>(FAMILIES)
  const [factsText, setFactsText] = useState("")
  const [includeFacts, setIncludeFacts] = useState(true)
  const [pinText, setPinText] = useState("")
  const [documentIds, setDocumentIds] = useState<string[]>([])
  const [statutePinIds, setStatutePinIds] = useState<string[]>([])
  const [sources, setSources] = useState<SourceList | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)
  const lockFamily = Boolean(draftId)

  useEffect(() => {
    if (!signedIn || !matterId || !auth.uid) return
    let cancelled = false
    void getFunction(auth, "/api/d4/ghostwriter/listSourceMaterial", { matterId }).then((result) => {
      if (cancelled || !result.ok || !result.body || typeof result.body !== "object") return
      const listed = result.body as SourceList
      setSources(listed)
      if (Array.isArray(listed.families) && listed.families.length > 0) {
        setFamilies(listed.families)
        setFamily((current) => (listed.families!.some((row) => row.id === current) ? current : listed.families![0]!.id))
      }
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth])

  const generatedId = call ? draftIdOf(call.body) ?? "" : ""

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    const body: Record<string, unknown> = {
      includeFacts,
      factsText,
      citationPins: parsePins(pinText),
      documentIds,
      statutePinIds,
    }
    if (draftId) {
      body.draftId = draftId
      if (baseVersion !== null && baseVersion !== undefined) body.baseVersion = baseVersion
    } else {
      body.matterId = matterId
      body.family = family
    }
    const result = await postFunction(auth, "/api/d4/ghostwriter/generateDraft", body)
    setCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const payload = result.body as {
        draft?: { draftId?: string; currentVersion?: number }
        version?: number
        title?: string
        body?: string
        requiresHumanReview?: boolean
        neverAutoFiled?: boolean
      }
      const id = payload.draft?.draftId ?? ""
      if (id !== "" && payload.requiresHumanReview === true && payload.neverAutoFiled === true) {
        onGenerated?.({
          draftId: id,
          version: typeof payload.version === "number" ? payload.version : payload.draft?.currentVersion ?? 1,
          title: typeof payload.title === "string" ? payload.title : "",
          body: typeof payload.body === "string" ? payload.body : "",
          requiresHumanReview: true,
          neverAutoFiled: true,
        })
      }
    }
    setBusy(false)
  }

  return (
    <section id="generate" className="flex flex-col gap-3 border p-3">
      <h2 className="font-heading text-xl">Generate draft</h2>
      <p className="text-sm">
        AI-generated working draft. Human review is required before export or filing. This instrument is not filed and is
        not sent anywhere.
      </p>
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Document family
          <select
            className="h-8 border px-2"
            data-testid="generate-family"
            value={family}
            disabled={!signedIn || lockFamily}
            onChange={(event) => setFamily(event.target.value)}
          >
            {families.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={includeFacts}
            disabled={!signedIn}
            onChange={(event) => setIncludeFacts(event.target.checked)}
          />
          Include matter facts
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Additional facts from the file
          <textarea
            className="min-h-24 border px-2 py-1 text-sm"
            data-testid="generate-facts"
            value={factsText}
            disabled={!signedIn}
            onChange={(event) => setFactsText(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Case-law pins (citation | locator), one per line
          <textarea
            className="min-h-20 border px-2 py-1 text-sm"
            data-testid="generate-pins"
            value={pinText}
            disabled={!signedIn}
            placeholder="PLD 2099 SC 1 | p. 12"
            onChange={(event) => setPinText(event.target.value)}
          />
        </label>
        {sources?.documents && sources.documents.length > 0 ? (
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend>Vault documents (only checked items are sent)</legend>
            {sources.documents.map((doc) => (
              <label key={doc.documentId} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={documentIds.includes(doc.documentId)}
                  disabled={!signedIn}
                  onChange={(event) => {
                    setDocumentIds((current) =>
                      event.target.checked ? [...current, doc.documentId] : current.filter((id) => id !== doc.documentId)
                    )
                  }}
                />
                {doc.title || doc.filename || doc.documentId}
              </label>
            ))}
          </fieldset>
        ) : null}
        {sources?.statutePins && sources.statutePins.length > 0 ? (
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend>Statute pins (only checked items are sent)</legend>
            {sources.statutePins.map((pin) => (
              <label key={pin.pinId} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={statutePinIds.includes(pin.pinId)}
                  disabled={!signedIn}
                  onChange={(event) => {
                    setStatutePinIds((current) =>
                      event.target.checked ? [...current, pin.pinId] : current.filter((id) => id !== pin.pinId)
                    )
                  }}
                />
                Section {pin.sectionNumber} ({pin.locator})
              </label>
            ))}
          </fieldset>
        ) : null}
        <Button type="submit" data-testid="generate-draft-submit" disabled={!signedIn || busy}>
          Generate draft
        </Button>
      </form>
      {call ? (
        <ApiOutcome step="generateDraft" status={call.status} body={call.body} identifier={draftIdOf(call.body)} />
      ) : null}
      {generatedId ? (
        <p className="text-sm">
          Generated draft id <span data-testid="generate-draft-id">{generatedId}</span>
        </p>
      ) : null}
      {call?.ok ? (
        <p className="text-sm" data-testid="human-review-banner">
          Human review is required before export or filing. This draft is not filed and is not sent anywhere.
        </p>
      ) : null}
    </section>
  )
}
