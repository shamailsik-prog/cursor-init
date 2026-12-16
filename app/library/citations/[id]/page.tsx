import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

/** Stable Module 34 route; citation viewer ships in Module 21 (#338). */
export default async function CitationViewerPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Citation / judgment (stable link)</h1>
      <p className="text-sm text-muted-foreground">
        This path reserves <code>/library/citations/{id}</code> for related-judgment links. The citation viewer module is
        not on this branch yet.
      </p>
      <Link className="text-sm underline" href="/library">
        Back to law library browse
      </Link>
    </div>
  )
}