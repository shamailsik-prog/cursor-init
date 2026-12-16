import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

/** Stable Module 34 route; citation viewer lives in Module 21 (`/practice/library/citations`). */
export default async function CitationViewerPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Citation / judgment (stable link)</h1>
      <p className="text-sm text-muted-foreground">
        This path reserves <code>/library/citations/{id}</code> for related-judgment links from the law library. Use the
        citation viewer for search, treatment and pins.
      </p>
      <Link className="text-sm underline" href="/practice/library/citations">
        Go to citation viewer (Module 21)
      </Link>
      <Link className="text-sm underline" href="/library">
        Back to law library browse
      </Link>
    </div>
  )
}