import Link from "next/link"

type Props = { params: Promise<{ id: string }> }

export default async function StatuteSectionPage({ params }: Props) {
  const { id } = await params
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Statute section</h1>
      <p className="text-sm text-muted-foreground">
        Stable route for Module 22 viewer integration. Section id: <code>{id}</code>
      </p>
      <Link className="text-sm underline" href="/library">
        Back to law library
      </Link>
    </div>
  )
}