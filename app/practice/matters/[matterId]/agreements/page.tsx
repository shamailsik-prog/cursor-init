"use client"

import { useEffect, useState, type FormEvent } from "react"
import { useParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { judgeStep } from "@/app/practice/outcome"
import { MatterNav } from "@/app/practice/matter-nav"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type AgreementTypeRow = { id: string; name: string; requiredFields?: string[]; optionalClauseTypeIds?: string[] }
type GapRow = { field?: string; severity?: string; message?: string; placeholder?: string }
type BriefItem = { briefId?: string; title?: string; agreementTypeId?: string }
type Assembled = {
  contractId?: string
  briefId?: string
  currentVersion?: number
  assembledBody?: string
  gaps?: GapRow[]
  agreementTypeId?: string
}

function downloadBase64(filename: string, mediaType: string, bytesBase64: string) {
  const binary = atob(bytesBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }))
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function CorporateAgreementsScreen() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [types, setTypes] = useState<LawyerCall | null>(null)
  const [list, setList] = useState<LawyerCall | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)
  const [agreementTypeId, setAgreementTypeId] = useState("nda")
  const [title, setTitle] = useState("")
  const [partyA, setPartyA] = useState("")
  const [partyB, setPartyB] = useState("")
  const [consideration, setConsideration] = useState("")
  const [keyTerms, setKeyTerms] = useState("")
  const [governingLaw, setGoverningLaw] = useState("Laws of Pakistan [REQUIRES VERIFICATION]")
  const [governingCity, setGoverningCity] = useState("Karachi")
  const [disputeForum, setDisputeForum] = useState("")
  const [effectiveDate, setEffectiveDate] = useState("")

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d4/agreements/listAgreementTypes", {}).then((result) => {
      if (!cancelled) setTypes(result)
    })
    void getFunction(auth, "/api/d4/agreements/listBriefs", { matterId, limit: 20 }).then((result) => {
      if (!cancelled) setList(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, call])

  const typeBody =
    types?.body && typeof types.body === "object" ? (types.body as { agreementTypes?: AgreementTypeRow[] }) : null
  const agreementTypes = typeBody?.agreementTypes ?? []
  const listIdentifier =
    list?.body && typeof list.body === "object" && Array.isArray((list.body as { items?: unknown }).items) ? "list" : null
  const listJudged = list ? judgeStep({ status: list.status, body: list.body, identifier: listIdentifier }) : null
  const items =
    listIdentifier && list?.body && typeof list.body === "object" ? (list.body as { items: BriefItem[] }).items : []
  const assembled = call?.body && typeof call.body === "object" ? (call.body as Assembled) : null
  const gaps = assembled?.gaps ?? []

  async function onAssemble(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    setExportCall(null)
    const result = await postFunction(auth, "/api/d4/agreements/assembleFromBrief", {
      matterId,
      agreementTypeId,
      title: title.trim(),
      partyA: partyA.trim(),
      partyB: partyB.trim(),
      consideration: consideration.trim(),
      keyTerms: keyTerms.trim(),
      governingLaw: governingLaw.trim(),
      governingCity: governingCity.trim(),
      disputeForum: disputeForum.trim(),
      effectiveDate: effectiveDate.trim(),
    })
    setCall(result)
    setBusy(false)
  }

  async function onExport(format: "docx" | "pdf") {
    if (!assembled?.contractId) return
    setBusy(true)
    const result = await getFunction(auth, "/api/d4/agreements/exportAgreement", {
      contractId: assembled.contractId,
      format,
    })
    setExportCall(result)
    if (result.ok && result.body && typeof result.body === "object") {
      const body = result.body as { filename?: string; mediaType?: string; bytesBase64?: string }
      if (body.filename && body.mediaType && body.bytesBase64) downloadBase64(body.filename, body.mediaType, body.bytesBase64)
    }
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl">Corporate agreements</h1>
      <p className="text-sm">
        Brief-to-agreement assembly on the Contract Maker clause library and Templates Engine. Seed text is a labelled
        synthetic sample. Facts come from this matter. Pakistani-law references are marked [REQUIRES VERIFICATION].
        Missing brief fields become [[GAP]] placeholders and a checklist.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {list && listJudged?.kind === "failure" ? (
        <ApiOutcome step="listBriefs" status={list.status} body={list.body} identifier={listIdentifier} />
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {items.map((item) =>
            item.briefId ? (
              <li key={item.briefId}>
                {item.title || item.briefId} · {item.agreementTypeId}
              </li>
            ) : null
          )}
        </ul>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onAssemble(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Agreement type
          <select
            className="h-8 border px-2"
            value={agreementTypeId}
            disabled={!signedIn}
            onChange={(event) => setAgreementTypeId(event.target.value)}
          >
            {(agreementTypes.length > 0 ? agreementTypes : [{ id: "nda", name: "Non-disclosure agreement" }]).map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          First party
          <Input value={partyA} onChange={(event) => setPartyA(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Second party
          <Input value={partyB} onChange={(event) => setPartyB(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Consideration
          <Input value={consideration} onChange={(event) => setConsideration(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Key terms
          <Input value={keyTerms} onChange={(event) => setKeyTerms(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Governing law
          <Input value={governingLaw} onChange={(event) => setGoverningLaw(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Governing city
          <Input value={governingCity} onChange={(event) => setGoverningCity(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Dispute forum
          <Input value={disputeForum} onChange={(event) => setDisputeForum(event.target.value)} disabled={!signedIn} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Effective date
          <Input value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} disabled={!signedIn} />
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Assemble from brief
        </Button>
      </form>
      {call ? (
        <ApiOutcome step="assembleFromBrief" status={call.status} body={call.body} identifier={assembled?.contractId ?? assembled?.briefId ?? null} />
      ) : null}
      {assembled?.contractId ? (
        <p className="text-sm">
          Contract id <span data-testid="agreement-contract-id">{assembled.contractId}</span>
        </p>
      ) : null}
      {assembled?.briefId ? (
        <p className="text-sm">
          Brief id <span data-testid="agreement-brief-id">{assembled.briefId}</span>
        </p>
      ) : null}
      {gaps.length > 0 ? (
        <section>
          <h2 className="font-heading text-lg">Gap checklist</h2>
          <ul className="flex flex-col gap-1 text-sm" data-testid="agreement-gaps">
            {gaps.map((gap) => (
              <li key={`${gap.field}-${gap.placeholder}`}>
                {gap.severity}: {gap.message} {gap.placeholder}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {assembled?.assembledBody ? (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap border p-2 text-sm">{assembled.assembledBody}</pre>
      ) : null}
      {assembled?.contractId ? (
        <div className="flex flex-wrap gap-3">
          <Button type="button" disabled={!signedIn || busy} onClick={() => void onExport("docx")}>
            Export DOCX
          </Button>
          <Button type="button" disabled={!signedIn || busy} onClick={() => void onExport("pdf")}>
            Export PDF
          </Button>
        </div>
      ) : null}
      {exportCall ? (
        <ApiOutcome
          step="exportAgreement"
          status={exportCall.status}
          body={exportCall.body}
          identifier={assembled?.contractId ?? null}
        />
      ) : null}
    </main>
  )
}

export default function CorporateAgreementsPage() {
  const { auth } = useLawyerAuth()
  return <CorporateAgreementsScreen key={auth.uid || "signed-out"} />
}
