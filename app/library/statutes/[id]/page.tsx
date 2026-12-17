import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

/** Stable Module 34 route; full statute viewer ships in Module 22 (#336). */
export default async function StatuteSectionPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Statute section (stable link)</h1>
      <p className="text-sm text-muted-foreground">
        This path reserves <code>/library/statutes/{id}</code> for law-library deep links. The statutes viewer module is not
        on this branch yet.
      </p>
      <Link className="text-sm underline" href="/library">
        Back to law library browse
      </Link>
    </div>
  )
}