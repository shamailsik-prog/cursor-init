"use client"

import { useCallback, useMemo, useState } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"
import { getFunction, postFunction, readCode } from "@/app/practice/calls"

type SectionRow = {
  sectionId: string
  actName: string
  sectionNumber: string
  title: string | null
  jurisdiction: string
  subject: string
  statuteHref: string
}

type BrowseBody = {
  facets?: { jurisdictions: string[]; subjects: string[]; acts: Array<{ id: string; name: string; jurisdiction: string }> }
  items?: SectionRow[]
}

type RelatedBody = {
  sectionCitationLinkage?: "available" | "partial" | "unavailable"
  items?: Array<{
    judgmentId: string
    caseTitle: string
    primaryCitation: string | null
    courtLabel: string | null
    decisionYear: number | null
    citationHref: string
  }>
}

export default function LawLibraryPage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [jurisdiction, setJurisdiction] = useState<string>("all")
  const [subject, setSubject] = useState<string>("all")
  const [actId, setActId] = useState<string>("all")
  const [search, setSearch] = useState("")
  const [sections, setSections] = useState<SectionRow[]>([])
  const [browseCursor, setBrowseCursor] = useState<string | null>(null)
  const [facets, setFacets] = useState<BrowseBody["facets"]>()
  const [selected, setSelected] = useState<SectionRow | null>(null)
  const [related, setRelated] = useState<RelatedBody["items"]>([])
  const [relatedLinkage, setRelatedLinkage] = useState<RelatedBody["sectionCitationLinkage"]>("available")
  const [courtFilter, setCourtFilter] = useState("")
  const [yearFilter, setYearFilter] = useState("")
  const [relatedSearch, setRelatedSearch] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const acts = useMemo(() => facets?.acts ?? [], [facets])

  const loadBrowse = useCallback(
    async (opts?: { append?: boolean; cursor?: string | null }) => {
      if (!auth.idToken) return
      setBusy(true)
      setError(null)
      const result = await getFunction(auth, "/api/d5/library/browseLibrary", {
        jurisdiction: jurisdiction === "all" ? undefined : jurisdiction,
        subject: subject === "all" ? undefined : subject,
        actId: actId === "all" ? undefined : actId,
        q: search.trim() || undefined,
        limit: 50,
        cursor: opts?.cursor ?? undefined,
      })
      setBusy(false)
      if (!result.ok) {
        setError(readCode(result.body))
        return
      }
      const body = result.body as BrowseBody & { nextCursor?: string | null }
      setFacets(body.facets)
      const next = body.nextCursor ?? null
      setBrowseCursor(next)
      setSections((prev) => (opts?.append ? [...prev, ...(body.items ?? [])] : (body.items ?? [])))
    },
    [actId, auth, jurisdiction, search, subject]
  )

  const loadRelated = useCallback(
    async (section: SectionRow) => {
      if (!auth.idToken) return
      setSelected(section)
      setBusy(true)
      setError(null)
      const result = await getFunction(auth, "/api/d5/library/getRelatedJudgments", {
        sectionId: section.sectionId,
        courtId: courtFilter.trim() || undefined,
        year: yearFilter.trim() ? Number(yearFilter) : undefined,
        q: relatedSearch.trim() || undefined,
        limit: 30,
      })
      setBusy(false)
      if (!result.ok) {
        setError(readCode(result.body))
        setRelated([])
        return
      }
      const body = result.body as RelatedBody
      setRelatedLinkage(body.sectionCitationLinkage ?? "available")
      setRelated(body.items ?? [])
    },
    [auth, courtFilter, relatedSearch, yearFilter]
  )

  async function bookmark(section: SectionRow) {
    if (!auth.idToken) return
    const result = await postFunction(auth, "/api/d5/library/bookmarkAuthority", {
      authorityKind: "statute_section",
      authorityId: section.sectionId,
    })
    if (!result.ok) setError(readCode(result.body))
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Law library</CardTitle>
          <CardDescription>Browse statutes by jurisdiction and Act; open a section to see judgments that cite it.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-3 md:grid-cols-4">
            <Select value={jurisdiction} onValueChange={(value) => setJurisdiction(value ?? "all")}>
              <SelectTrigger>
                <SelectValue placeholder="Jurisdiction" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All jurisdictions</SelectItem>
                {(facets?.jurisdictions ?? []).map((j) => (
                  <SelectItem key={j} value={j}>
                    {j}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={subject} onValueChange={(value) => setSubject(value ?? "all")}>
              <SelectTrigger>
                <SelectValue placeholder="Subject" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All subjects</SelectItem>
                {(facets?.subjects ?? []).map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={actId} onValueChange={(value) => setActId(value ?? "all")}>
              <SelectTrigger>
                <SelectValue placeholder="Act" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Acts</SelectItem>
                {acts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input placeholder="Search sections…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {!ready ? <p className="text-sm text-muted-foreground">Checking session…</p> : null}
          {ready && !signedIn ? <p className="text-sm text-muted-foreground">Sign in to browse the law library.</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !signedIn} onClick={() => void loadBrowse()}>
              {busy ? "Loading…" : "Browse statutes"}
            </Button>
            {browseCursor ? (
              <Button
                type="button"
                variant="secondary"
                disabled={busy || !signedIn}
                onClick={() => void loadBrowse({ append: true, cursor: browseCursor })}
              >
                Load more sections
              </Button>
            ) : null}
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sections</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Jurisdiction</TableHead>
                <TableHead>Act</TableHead>
                <TableHead>Section</TableHead>
                <TableHead>Title</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sections.map((row) => (
                <TableRow key={row.sectionId}>
                  <TableCell>{row.jurisdiction}</TableCell>
                  <TableCell>{row.actName}</TableCell>
                  <TableCell>
                    <Link className="underline" href={row.statuteHref}>
                      {row.sectionNumber}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-xs truncate">{row.title}</TableCell>
                  <TableCell className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="secondary" onClick={() => void loadRelated(row)}>
                      Related judgments
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => void bookmark(row)}>
                      Bookmark
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {selected ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Judgments citing{" "}
              <Link className="underline" href={selected.statuteHref}>
                {selected.actName} § {selected.sectionNumber}
              </Link>
            </CardTitle>
            <CardDescription>Filtered by your clearance; corpus reader only.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Input placeholder="Court filter" value={courtFilter} onChange={(e) => setCourtFilter(e.target.value)} />
              <Input placeholder="Year" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)} />
              <Input placeholder="Search judgments…" value={relatedSearch} onChange={(e) => setRelatedSearch(e.target.value)} />
            </div>
            <Button type="button" size="sm" onClick={() => void loadRelated(selected)}>
              Apply filters
            </Button>
            {relatedLinkage === "unavailable" ? (
              <p className="text-sm text-muted-foreground">
                Related judgments are unavailable: the published corpus does not link judgments to statute section ids
                yet (publication does not populate <code>statutes_cited</code>). This is not an empty docket.
              </p>
            ) : null}
            {relatedLinkage === "partial" ? (
              <p className="text-sm text-muted-foreground">
                No published judgments cite this section id in the corpus yet. Other sections do have citation links; this
                is not proof of an empty docket for this provision.
              </p>
            ) : null}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Citation</TableHead>
                  <TableHead>Court [REQUIRES VERIFICATION]</TableHead>
                  <TableHead>Year [REQUIRES VERIFICATION]</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(related ?? []).map((j) => (
                  <TableRow key={j.judgmentId}>
                    <TableCell>
                      <Link className="underline" href={j.citationHref}>
                        {j.caseTitle}
                      </Link>
                    </TableCell>
                    <TableCell>{j.primaryCitation ?? "—"}</TableCell>
                    <TableCell>{j.courtLabel ?? "—"}</TableCell>
                    <TableCell>{j.decisionYear ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}