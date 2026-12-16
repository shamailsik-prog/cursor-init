import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

/** Stable Module 34 route; full statute viewer lives in Module 22 (`/practice/statutes`). */
export default async function StatuteSectionPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Statute section (stable link)</h1>
      <p className="text-sm text-muted-foreground">
        This path reserves <code>/library/statutes/{id}</code> for law-library deep links. Open the statutes viewer for
        corpus text, as-at versions and amendments.
      </p>
      <Link className="text-sm underline" href="/practice/statutes">
        Go to statutes viewer (Module 22)
      </Link>
      <Link className="text-sm underline" href="/library">
        Back to law library browse
      </Link>
    </div>
  )
}