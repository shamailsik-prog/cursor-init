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

type ContractTypeRow = { id: string; name: string; defaultClauseTypeIds?: string[] }
type ClauseTypeRow = { id: string; name: string }
type ContractItem = { contractId?: string; title?: string; contractTypeId?: string; currentVersion?: number }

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

function ContractMakerScreen() {
  const params = useParams<{ matterId: string }>()
  const matterId = params.matterId
  const { auth, ready, signedIn } = useLawyerAuth()
  const [types, setTypes] = useState<LawyerCall | null>(null)
  const [list, setList] = useState<LawyerCall | null>(null)
  const [call, setCall] = useState<LawyerCall | null>(null)
  const [exportCall, setExportCall] = useState<LawyerCall | null>(null)
  const [busy, setBusy] = useState(false)
  const [contractTypeId, setContractTypeId] = useState("nda")
  const [title, setTitle] = useState("")
  const [partyA, setPartyA] = useState("")
  const [partyB, setPartyB] = useState("")
  const [effectiveDate, setEffectiveDate] = useState("")
  const [governingCity, setGoverningCity] = useState("Karachi")
  const [insertClauseTypeId, setInsertClauseTypeId] = useState("taxes")

  useEffect(() => {
    if (!signedIn || !matterId) return
    let cancelled = false
    void getFunction(auth, "/api/d4/contracts/listContractTypes", {}).then((result) => {
      if (!cancelled) setTypes(result)
    })
    void getFunction(auth, "/api/d4/contracts/listContracts", { matterId, limit: 20 }).then((result) => {
      if (!cancelled) setList(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, matterId, auth, call])

  const typeBody =
    types?.body && typeof types.body === "object"
      ? (types.body as { contractTypes?: ContractTypeRow[]; clauseTypes?: ClauseTypeRow[] })
      : null
  const contractTypes = typeBody?.contractTypes ?? []
  const clauseTypes = typeBody?.clauseTypes ?? []
  const listIdentifier =
    list?.body && typeof list.body === "object" && Array.isArray((list.body as { items?: unknown }).items) ? "list" : null
  const listJudged = list ? judgeStep({ status: list.status, body: list.body, identifier: listIdentifier }) : null
  const items =
    listIdentifier && list?.body && typeof list.body === "object" ? (list.body as { items: ContractItem[] }).items : []
  const created =
    call?.body && typeof call.body === "object" ? (call.body as { contractId?: string; currentVersion?: number; assembledBody?: string }) : null

  async function onCreate(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setCall(null)
    setExportCall(null)
    const result = await postFunction(auth, "/api/d4/contracts/createContract", {
      matterId,
      contractTypeId,
      title: title.trim(),
      variables: { partyA: partyA.trim(), partyB: partyB.trim(), effectiveDate: effectiveDate.trim(), governingCity: governingCity.trim() },
    })
    setCall(result)
    setBusy(false)
  }

  async function onInsert() {
    if (!created?.contractId || created.currentVersion === undefined) return
    setBusy(true)
    const result = await postFunction(auth, "/api/d4/contracts/insertClause", {
      contractId: created.contractId,
      baseVersion: created.currentVersion,
      clauseTypeId: insertClauseTypeId,
    })
    setCall(result)
    setBusy(false)
  }

  async function onExport(format: "docx" | "pdf") {
    if (!created?.contractId) return
    setBusy(true)
    const result = await getFunction(auth, "/api/d4/contracts/exportContract", { contractId: created.contractId, format })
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
      <h1 className="font-heading text-2xl">Contract Maker</h1>
      <p className="text-sm">
        Assembles a contract from the clause library. Seed text is a labelled synthetic sample. Facts come from this
        matter. Pakistani-law references are marked [REQUIRES VERIFICATION].
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {list && listJudged?.kind === "failure" ? (
        <ApiOutcome step="listContracts" status={list.status} body={list.body} identifier={listIdentifier} />
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {items.map((item) =>
            item.contractId ? (
              <li key={item.contractId}>
                {item.title || item.contractId} · {item.contractTypeId} · v{item.currentVersion}
              </li>
            ) : null
          )}
        </ul>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onCreate(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Contract type
          <select
            className="h-8 border px-2"
            value={contractTypeId}
            disabled={!signedIn}
            onChange={(event) => setContractTypeId(event.target.value)}
          >
            {(contractTypes.length > 0 ? contractTypes : [{ id: "nda", name: "Non-disclosure agreement" }]).map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          First party
          <Input value={partyA} onChange={(event) => setPartyA(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Second party
          <Input value={partyB} onChange={(event) => setPartyB(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Effective date
          <Input value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} disabled={!signedIn} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Governing city
          <Input value={governingCity} onChange={(event) => setGoverningCity(event.target.value)} disabled={!signedIn} required />
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Assemble contract
        </Button>
      </form>
      {call ? <ApiOutcome step="createContract" status={call.status} body={call.body} identifier={created?.contractId ?? null} /> : null}
      {created?.contractId ? (
        <p className="text-sm">
          Contract id <span data-testid="contract-id">{created.contractId}</span>
        </p>
      ) : null}
      {created?.assembledBody ? (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap border p-2 text-sm">{created.assembledBody}</pre>
      ) : null}
      {created?.contractId ? (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Insert clause
            <select
              className="h-8 border px-2"
              value={insertClauseTypeId}
              disabled={!signedIn || busy}
              onChange={(event) => setInsertClauseTypeId(event.target.value)}
            >
              {(clauseTypes.length > 0 ? clauseTypes : [{ id: "taxes", name: "Taxes" }]).map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" disabled={!signedIn || busy} onClick={() => void onInsert()}>
            Insert clause
          </Button>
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
          step="exportContract"
          status={exportCall.status}
          body={exportCall.body}
          identifier={created?.contractId ?? null}
        />
      ) : null}
    </main>
  )
}

export default function ContractMakerPage() {
  const { auth } = useLawyerAuth()
  return <ContractMakerScreen key={auth.uid || "signed-out"} />
}
