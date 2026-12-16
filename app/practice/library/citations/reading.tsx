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
