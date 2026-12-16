import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

export default async function CitationViewerPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Citation / judgment</h1>
      <p className="text-sm text-muted-foreground">
        Stable route for Module 21 viewer integration. Judgment id: <code>{id}</code>
      </p>
      <Link className="text-sm underline" href="/library">
        Back to law library
      </Link>
    </div>
  )
}