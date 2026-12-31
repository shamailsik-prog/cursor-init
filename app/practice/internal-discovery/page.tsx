"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, postFunction, type LawyerCall } from "@/app/practice/calls"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type Hit = {
  artifactType: string
  artifactId: string
  title: string
  excerpt: string
  score: number
  classification: string
  sourceMatterId: string
}

type Similar = {
  matterId: string
  score: number
  artifactCount: number
  matchedTerms: string[]
}

function hitsOf(body: unknown): Hit[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as Hit[]) : null
}

function similarOf(body: unknown): Similar[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const items = (body as { items?: unknown }).items
  return Array.isArray(items) ? (items as Similar[]) : null
}

export default function InternalDiscoveryPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [targetMatterId, setTargetMatterId] = useState("")
  const [query, setQuery] = useState("")
  const [types, setTypes] = useState("")
  const [searchCall, setSearchCall] = useState<LawyerCall | null>(null)
  const [similarCall, setSimilarCall] = useState<LawyerCall | null>(null)
  const [reuseCall, setReuseCall] = useState<LawyerCall | null>(null)
  const [preview, setPreview] = useState("")
  const [busy, setBusy] = useState(false)

  async function onSearch(event: FormEvent) {
    event.preventDefault()
    if (!signedIn) return
    setBusy(true)
    const params: Record<string, string> = {
      targetMatterId: targetMatterId.trim(),
      q: query.trim(),
    }
    if (types.trim() !== "") params.types = types.trim()
    const next = await getFunction(auth, "/api/d5/internal-discovery/searchInternal", params)
    setSearchCall(next)
    setBusy(false)
  }

  async function onSimilar() {
    if (!signedIn) return
    setBusy(true)
    const next = await getFunction(auth, "/api/d5/internal-discovery/getSimilarMatters", {
      targetMatterId: targetMatterId.trim(),
      q: query.trim(),
    })
    setSimilarCall(next)
    setBusy(false)
  }

  async function onReuse(hit: Hit) {
    if (!signedIn) return
    setBusy(true)
    const next = await postFunction(auth, "/api/d5/internal-discovery/reuseArtifact", {
      targetMatterId: targetMatterId.trim(),
      artifactType: hit.artifactType,
      artifactId: hit.artifactId,
    })
    setReuseCall(next)
    if (next.ok && next.body && typeof next.body === "object" && !Array.isArray(next.body)) {
      const masked = (next.body as { maskedText?: unknown }).maskedText
      setPreview(typeof masked === "string" ? masked : "")
    }
    setBusy(false)
  }

  const hits = searchCall?.ok ? hitsOf(searchCall.body) : null
  const similar = similarCall?.ok ? similarOf(similarCall.body) : null

  return (
    <main className="space-y-6 p-4">
      <h1 className="text-2xl font-semibold">Internal precedent discovery</h1>
      <p className="text-sm text-muted-foreground">
        Deterministic keyword search over your firm&apos;s drafts, argument sets, research notes and compendiums on matters you can
        read. Masked excerpts require lawyer review before reuse in another client&apos;s matter.
      </p>
      {!ready ? (
        <p>Loading session…</p>
      ) : !signedIn ? (
        <p>
          Sign in from <Link href="/practice/intake">practice home</Link>.
        </p>
      ) : (
        <form className="flex max-w-xl flex-col gap-3" onSubmit={onSearch}>
          <label className="text-sm font-medium">
            Target matter id
            <Input value={targetMatterId} onChange={(e) => setTargetMatterId(e.target.value)} required />
          </label>
          <label className="text-sm font-medium">
            Issue query (keyword search)
            <Input value={query} onChange={(e) => setQuery(e.target.value)} required minLength={2} />
          </label>
          <label className="text-sm font-medium">
            Artefact types (optional, comma-separated)
            <Input
              value={types}
              onChange={(e) => setTypes(e.target.value)}
              placeholder="research_note,argument_set,compendium,draft"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              Search internal precedents
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void onSimilar()}>
              Similar matters
            </Button>
          </div>
        </form>
      )}
      {searchCall ? (
        <ApiOutcome
          step="searchInternal"
          status={searchCall.status}
          body={searchCall.body}
          identifier={targetMatterId.trim() || null}
        />
      ) : null}
      {hits && hits.length > 0 && (
        <section>
          <h2 className="text-lg font-medium">Matches</h2>
          <ul className="space-y-3">
            {hits.map((hit) => (
              <li key={`${hit.artifactType}-${hit.artifactId}`} className="rounded border p-3 text-sm">
                <div className="font-medium">
                  {hit.title}{" "}
                  <span className="text-muted-foreground">
                    ({hit.artifactType} · {hit.sourceMatterId} · score {hit.score})
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap">{hit.excerpt}</p>
                <Button type="button" size="sm" className="mt-2" disabled={busy} onClick={() => void onReuse(hit)}>
                  Preview masked excerpt
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {similarCall ? (
        <ApiOutcome
          step="getSimilarMatters"
          status={similarCall.status}
          body={similarCall.body}
          identifier={targetMatterId.trim() || null}
        />
      ) : null}
      {similar && similar.length > 0 && (
        <section>
          <h2 className="text-lg font-medium">Similar matters</h2>
          <ul className="list-disc pl-5 text-sm">
            {similar.map((row) => (
              <li key={row.matterId}>
                {row.matterId} — score {row.score}, {row.artifactCount} artefact(s)
              </li>
            ))}
          </ul>
        </section>
      )}
      {reuseCall ? (
        <ApiOutcome step="reuseArtifact" status={reuseCall.status} body={reuseCall.body} identifier={preview ? "excerpt" : null} />
      ) : null}
      {preview !== "" && (
        <section>
          <h2 className="text-lg font-medium">Masked excerpt (review before reuse)</h2>
          <pre className="whitespace-pre-wrap rounded bg-muted p-3 text-sm">{preview}</pre>
        </section>
      )}
    </main>
  )
}