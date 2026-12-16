import type { ReactNode } from "react"
import { cautionLabel, type CitationDetail } from "@/platform/library/citationView"

/** The treatment line and the reading label. Low-confidence and review rows never say Treatment OK. */
export function CitationReading({ detail }: { detail: CitationDetail }) {
  const caution = cautionLabel(detail.textCaution)
  return (
    <>
      {caution ? (
        <p className="text-sm font-medium" data-testid="citation-text-caution">
          {caution}
        </p>
      ) : null}
      <p data-testid="citation-treatment">
        Treatment {detail.treatment}
        {detail.overruledBy ? ` · overruled by ${detail.overruledBy}` : ""}
        {detail.isLandmark === true ? " · landmark" : ""}
        {detail.isLandmark === null ? " · landmark flag not on this reader" : ""}
      </p>
    </>
  )
}

function LinkBlock({
  title,
  available,
  empty,
  emptyLabel,
  error,
  testId,
  children,
}: {
  title: string
  available: boolean
  empty: boolean
  emptyLabel: string
  error: string
  testId: string
  children: ReactNode
}) {
  return (
    <section>
      <h3 className="font-medium">{title}</h3>
      {!available ? <p data-testid={testId}>{error}</p> : null}
      {available && empty ? <p>{emptyLabel}</p> : null}
      {available ? children : null}
    </section>
  )
}

/** Cited, citing, and statute links. A 404 is an error. An empty 200 list says none. */
export function CitationLinks({ detail }: { detail: CitationDetail }) {
  return (
    <>
      <LinkBlock
        title="Cited authorities"
        available={detail.linksAvailable}
        empty={detail.casesCited.length === 0}
        emptyLabel="None on this row."
        error="Cited authorities could not be loaded."
        testId="citation-links-error"
      >
        <ul>
          {detail.casesCited.map((citation) => (
            <li key={citation}>{citation}</li>
          ))}
        </ul>
      </LinkBlock>
      <LinkBlock
        title="Citing authorities"
        available={detail.linksAvailable && detail.citingAvailable}
        empty={detail.citing.length === 0}
        emptyLabel="No published citing authority on this row."
        error={detail.linksAvailable ? "Citing authorities are not on this reader." : "Citing authorities could not be loaded."}
        testId="citation-citing-error"
      >
        {detail.citingTruncated ? (
          <p data-testid="citation-citing-truncated">Further citing authorities were not included.</p>
        ) : null}
        <ul>
          {detail.citing.map((hit) => (
            <li key={hit.id}>{hit.citation}</li>
          ))}
        </ul>
      </LinkBlock>
      <LinkBlock
        title="Related statutes"
        available={detail.linksAvailable && detail.statutesAvailable}
        empty={detail.statutes.length === 0}
        emptyLabel="None on this row."
        error={detail.linksAvailable ? "Related statutes are not on this reader." : "Related statutes could not be loaded."}
        testId="citation-statutes-error"
      >
        <ul>
          {detail.statutes.map((statute) => (
            <li key={statute.label}>{statute.label}</li>
          ))}
        </ul>
      </LinkBlock>
    </>
  )
}
