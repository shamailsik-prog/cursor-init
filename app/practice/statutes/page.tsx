"use client"

import { useState, type FormEvent, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { pinIdOf, searchListMarker, sectionIdOf, statuteIdOf } from "@/app/practice/statutes/outcome-ids"
import { searchHitTarget } from "@/app/practice/statutes/search-hit"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

const ANNEX_A_JURISDICTIONS = ["Federal", "Sindh", "Punjab", "KP", "Balochistan", "ICT", "GB", "AJK"] as const

type StatuteSummary = {
  id?: string
  name?: string
  shortName?: string | null
  yearEnacted?: number | null
  jurisdiction?: string
}

type TreeNode = {
  id: string
  parentId: string | null
  kind: string
  label: string
  title: string
  sectionId?: string
}

type DiffOp = { type: "eq" | "add" | "del"; text: string }

type VersionMeta = {
  versionNo?: number
  effectiveFrom?: string
  effectiveTo?: string | null
  amendingInstrument?: { title?: string | null; number?: string | null; date?: string | null } | null
}

function codeOf(body: unknown): string {
  if (!body || typeof body !== "object") return ""
  const error = (body as { error?: { code?: unknown } }).error
  return error && typeof error.code === "string" ? error.code : ""
}

function asRecord(body: unknown): Record<string, unknown> | null {
  return body && typeof body === "object" ? (body as Record<string, unknown>) : null
}

export default function StatutesViewerPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [actQuery, setActQuery] = useState("")
  const [sectionQuery, setSectionQuery] = useState("")
  const [jurisdiction, setJurisdiction] = useState("")
  const [asAt, setAsAt] = useState("")
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [treeCall, setTreeCall] = useState<LawyerCall | null>(null)
  const [sectionCall, setSectionCall] = useState<LawyerCall | null>(null)
  const [diffCall, setDiffCall] = useState<LawyerCall | null>(null)
  const [pinCall, setPinCall] = useState<LawyerCall | null>(null)
  const [fromVersion, setFromVersion] = useState("")
  const [toVersion, setToVersion] = useState("")
  const [busy, setBusy] = useState(false)

  const searchBody = asRecord(searchCall?.body)
  const items = Array.isArray(searchBody?.items) ? (searchBody.items as Array<Record<string, unknown>>) : []
  const treeBody = asRecord(treeCall?.body)
  const tree = Array.isArray(treeBody?.tree) ? (treeBody.tree as TreeNode[]) : []
  const sectionBody = asRecord(sectionCall?.body)
  const sectionStatus = typeof sectionBody?.status === "string" ? sectionBody.status : ""
  const versions = Array.isArray(sectionBody?.versions) ? (sectionBody.versions as VersionMeta[]) : []
  const versionText =
    sectionStatus === "ok" && sectionBody?.version && typeof sectionBody.version === "object"
      ? String((sectionBody.version as { text?: unknown }).text ?? "")
      : ""
  const missingReason = sectionStatus === "missing" && typeof sectionBody?.reason === "string" ? sectionBody.reason : ""
  const diffBody = asRecord(diffCall?.body)
  const diffStatus = typeof diffBody?.status === "string" ? diffBody.status : ""
  const diffReason = diffStatus === "missing" && typeof diffBody?.reason === "string" ? diffBody.reason : ""
  const diffOps =
    diffStatus === "ok" && Array.isArray(diffBody?.ops) ? (diffBody.ops as DiffOp[]) : []
  const corpusDown = [searchCall, treeCall, sectionCall, diffCall, pinCall].some((call) => call && codeOf(call.body) === "corpus_unavailable")

  function renderNodes(parentId: string | null): ReactNode {
    return tree
      .filter((n) => n.parentId === parentId)
      .map((node) => (
        <li key={node.id} className="ml-3">
          {node.sectionId ? (
            <button
              type="button"
              className="underline"
              data-testid={`statute-node-${node.kind}`}
              onClick={() => void openSection(node.sectionId!)}
            >
              {node.kind} {node.label}
              {node.title && node.title !== node.label ? ` — ${node.title}` : ""}
            </button>
          ) : (
            <span>
              {node.kind} {node.label}
            </span>
          )}
          <ul>{renderNodes(node.id)}</ul>
        </li>
      ))
  }

  async function onSearch(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setSearchCall(null)
    setTreeCall(null)
    setSectionCall(null)
    setDiffCall(null)
    setPinCall(null)
    const result = await getFunction(auth, "/api/d5/library/searchStatutes", {
      act: actQuery.trim() || undefined,
      section: sectionQuery.trim() || undefined,
      jurisdiction: jurisdiction.trim() || undefined,
    })
    setSearchCall(result)
    setBusy(false)
  }

  async function openAct(statuteId: string) {
    setBusy(true)
    setTreeCall(null)
    setSectionCall(null)
    const result = await getFunction(auth, "/api/d5/library/getStatute", { statuteId })
    setTreeCall(result)
    setBusy(false)
  }

  async function openSection(sectionId: string) {
    setBusy(true)
    setSectionCall(null)
    setDiffCall(null)
    const result = await getFunction(auth, "/api/d5/library/getSection", {
      sectionId,
      asAt: asAt.trim() || undefined,
    })
    setSectionCall(result)
    setBusy(false)
  }

  async function onDiff(event: FormEvent) {
    event.preventDefault()
    const sectionId = typeof sectionBody?.sectionId === "string" ? sectionBody.sectionId : ""
    if (!sectionId) return
    setBusy(true)
    setDiffCall(null)
    const result = await getFunction(auth, "/api/d5/library/diffSectionVersions", {
      sectionId,
      fromVersion: fromVersion.trim(),
      toVersion: toVersion.trim(),
    })
    setDiffCall(result)
    setBusy(false)
  }

  async function onPin() {
    const sectionId = typeof sectionBody?.sectionId === "string" ? sectionBody.sectionId : ""
    const matterId = window.prompt("Matter id to pin this section to")
    if (!sectionId || !matterId) return
    setBusy(true)
    setPinCall(null)
    const result = await postFunction(auth, "/api/d5/library/pinStatuteSection", {
      matterId: matterId.trim(),
      sectionId,
      asAt: asAt.trim() || undefined,
    })
    setPinCall(result)
    setBusy(false)
  }

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl">Statutes</h1>
      <p className="text-sm">
        Reads the connected corpus only. A missing amendment version is shown as missing; the viewer does not write
        statute text.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {corpusDown ? (
        <p className="text-sm" data-testid="statutes-corpus-unavailable">
          Corpus unavailable. No statute text is shown.
        </p>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(event) => void onSearch(event)}>
        <label className="flex flex-col gap-1 text-sm">
          Search by Act
          <Input value={actQuery} onChange={(event) => setActQuery(event.target.value)} data-testid="statutes-act-query" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Search by section
          <Input
            value={sectionQuery}
            onChange={(event) => setSectionQuery(event.target.value)}
            data-testid="statutes-section-query"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Jurisdiction
          <select
            value={jurisdiction}
            onChange={(event) => setJurisdiction(event.target.value)}
            data-testid="statutes-jurisdiction"
            className="border bg-background px-3 py-2 text-sm"
          >
            <option value="">Any</option>
            {ANNEX_A_JURISDICTIONS.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          As at (YYYY-MM-DD)
          <Input value={asAt} onChange={(event) => setAsAt(event.target.value)} data-testid="statutes-as-at" placeholder="leave blank for current" />
        </label>
        <Button type="submit" disabled={!signedIn || busy}>
          Search statutes
        </Button>
      </form>
      {searchCall ? (
        <ApiOutcome
          step="searchStatutes"
          status={searchCall.status}
          body={searchCall.body}
          identifier={searchListMarker(searchCall.body)}
        />
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm" data-testid="statutes-search-results">
          {items.map((item, index) => {
            const statute = (item.statute as StatuteSummary | undefined) ?? (item as StatuteSummary)
            const target = searchHitTarget(item, statute)
            const id = target?.id ?? `row-${index}`
            const label = [statute.shortName || statute.name, item.sectionNumber].filter(Boolean).join(" s.")
            return (
              <li key={`${target?.kind ?? "none"}-${id}-${index}`}>
                {target?.kind === "section" ? (
                  <button type="button" className="underline" data-testid="statutes-search-hit" data-open="section" onClick={() => void openSection(target.id)}>
                    {label || id}
                  </button>
                ) : target?.kind === "act" ? (
                  <button type="button" className="underline" data-testid="statutes-search-hit" data-open="act" onClick={() => void openAct(target.id)}>
                    {label || id}
                  </button>
                ) : (
                  <span>{label || id}</span>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
      {tree.length > 0 ? (
        <nav aria-label="Statute tree" data-testid="statute-tree">
          <ul>{renderNodes(null)}</ul>
        </nav>
      ) : null}
      {sectionStatus === "ok" ? (
        <article className="flex flex-col gap-2 text-sm" data-testid="statute-section-text">
          <h2 className="font-heading text-xl">Section {String(sectionBody?.sectionNumber ?? "")}</h2>
          {sectionBody?.current === true ? (
            <p>Current corpus version.</p>
          ) : typeof sectionBody?.asAt === "string" && sectionBody.asAt.trim() !== "" ? (
            <p>Version in force as at {sectionBody.asAt}.</p>
          ) : (
            <p>Corpus version.</p>
          )}
          <pre className="whitespace-pre-wrap border p-3">{versionText}</pre>
          <Button type="button" onClick={() => void onPin()} disabled={!signedIn || busy}>
            Pin to matter
          </Button>
        </article>
      ) : null}
      {sectionStatus === "missing" ? (
        <p className="text-sm" data-testid="statute-section-missing">
          Missing version ({missingReason}). No text is shown.
        </p>
      ) : null}
      {versions.length > 0 ? (
        <section className="flex flex-col gap-2 text-sm" data-testid="statute-version-history">
          <h2 className="font-heading text-lg">Version history</h2>
          <ul>
            {versions.map((row) => (
              <li key={String(row.versionNo)}>
                v{row.versionNo} {row.effectiveFrom}
                {row.effectiveTo ? `–${row.effectiveTo}` : "–current"}
                {row.amendingInstrument?.title ? ` · ${row.amendingInstrument.title}` : ""}
              </li>
            ))}
          </ul>
          <form className="flex flex-wrap gap-2" onSubmit={(event) => void onDiff(event)}>
            <label className="text-sm">
              From
              <Input value={fromVersion} onChange={(event) => setFromVersion(event.target.value)} data-testid="statutes-diff-from" />
            </label>
            <label className="text-sm">
              To
              <Input value={toVersion} onChange={(event) => setToVersion(event.target.value)} data-testid="statutes-diff-to" />
            </label>
            <Button type="submit" disabled={!signedIn || busy}>
              Diff versions
            </Button>
          </form>
        </section>
      ) : null}
      {diffStatus === "missing" ? (
        <p className="text-sm" data-testid="statute-diff-missing">
          Missing version ({diffReason}). No text is shown.
        </p>
      ) : null}
      {diffOps.length > 0 ? (
        <pre className="whitespace-pre-wrap border p-3 text-sm" data-testid="statute-diff">
          {diffOps.map((op, i) => (
            <span key={`${op.type}-${i}`} data-diff={op.type}>
              {op.type === "add" ? `+${op.text}` : op.type === "del" ? `−${op.text}` : op.text}
            </span>
          ))}
        </pre>
      ) : null}
      {treeCall ? (
        <ApiOutcome step="getStatute" status={treeCall.status} body={treeCall.body} identifier={statuteIdOf(treeCall.body)} />
      ) : null}
      {sectionCall ? (
        <ApiOutcome
          step="getSection"
          status={sectionCall.status}
          body={sectionCall.body}
          identifier={sectionIdOf(sectionCall.body)}
          missing={sectionStatus === "missing"}
        />
      ) : null}
      {diffCall ? (
        <ApiOutcome
          step="diffSectionVersions"
          status={diffCall.status}
          body={diffCall.body}
          identifier={sectionIdOf(diffCall.body)}
          missing={diffStatus === "missing"}
        />
      ) : null}
      {pinCall ? (
        <ApiOutcome
          step="pinStatuteSection"
          status={pinCall.status}
          body={pinCall.body}
          identifier={pinIdOf(pinCall.body)}
        />
      ) : null}
    </main>
  )
}
